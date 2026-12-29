/* global document, window, MutationObserver, requestAnimationFrame, getComputedStyle */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { chmod, readFile, stat, mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { chromium, expect as playwrightExpect, webkit } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const expect = playwrightExpect.configure({ timeout: 15_000 });
const webkitMode = process.argv.some((argument) =>
  ['--webkit', '--p43-webkit'].includes(argument),
);
const browserType = webkitMode ? webkit : chromium;
const focused =
  webkitMode ||
  process.argv.some((argument) =>
    ['--chromium', '--p43-chromium'].includes(argument),
  );
let fixture;
try {
  const path = process.env.ARKEBRAID_BROWSER_FIXTURE;
  if (!path || !isAbsolute(path)) throw new Error();
  const info = await stat(path);
  if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error();
  fixture = JSON.parse(await readFile(path, 'utf8'));
  for (const field of [
    'origin',
    'username',
    'password',
    'projectName',
    'projectId',
    'collaborationProjectId',
    'agentToken',
    'screenshotDir',
  ])
    if (typeof fixture[field] !== 'string' || fixture[field].length === 0)
      throw new Error();
  const origin = new URL(fixture.origin);
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.origin !== fixture.origin ||
    origin.username ||
    origin.password ||
    !isAbsolute(fixture.screenshotDir)
  )
    throw new Error();
} catch {
  throw new Error(
    'Interface assertions require a private, valid browser fixture file.',
  );
}

const locales = ['en', 'de', 'es', 'fr'];
const themes = ['light', 'dark', 'system'];
const text = {
  en: {
    login: 'Login',
    password: 'Password',
    submit: 'Sign in',
    language: 'Language',
    theme: 'Theme',
    timezone: 'Time zone',
    projects: 'Projects',
    settings: 'Settings',
    open: 'Open menu',
    close: 'Close menu',
    validation: 'Please check the entered values.',
    invalidTimezone: 'Unknown time zone.',
    service: 'The service is temporarily unavailable.',
  },
  de: {
    login: 'Anmeldename',
    password: 'Passwort',
    submit: 'Anmelden',
    language: 'Sprache',
    theme: 'Design',
    timezone: 'Zeitzone',
    projects: 'Projekte',
    settings: 'Einstellungen',
    open: 'Menü öffnen',
    close: 'Menü schließen',
    validation: 'Bitte prüfe die eingegebenen Werte.',
    invalidTimezone: 'Unbekannte Zeitzone.',
    service: 'Der Dienst ist vorübergehend nicht verfügbar.',
  },
  es: {
    login: 'Usuario',
    password: 'Contraseña',
    submit: 'Iniciar sesión',
    language: 'Idioma',
    theme: 'Tema',
    timezone: 'Zona horaria',
    projects: 'Proyectos',
    settings: 'Ajustes',
    open: 'Abrir menú',
    close: 'Cerrar menú',
    validation: 'Comprueba los valores introducidos.',
    invalidTimezone: 'Zona horaria desconocida.',
    service: 'El servicio no está disponible temporalmente.',
  },
  fr: {
    login: 'Identifiant',
    password: 'Mot de passe',
    submit: 'Se connecter',
    language: 'Langue',
    theme: 'Thème',
    timezone: 'Fuseau horaire',
    projects: 'Projets',
    settings: 'Paramètres',
    open: 'Ouvrir le menu',
    close: 'Fermer le menu',
    validation: 'Veuillez vérifier les valeurs saisies.',
    invalidTimezone: 'Fuseau horaire inconnu.',
    service: 'Le service est temporairement indisponible.',
  },
};
const runtime = {
  pageErrors: 0,
  consoleErrors: [],
  failedAssets: 0,
  externalRequests: 0,
  expectedCsp: false,
  capturingScreenshot: false,
  apiRequests: [],
};
const accessibility = [];
const contexts = [];
const redactions = new Set([
  fixture.password,
  fixture.username,
  fixture.agentToken,
  fixture.origin,
  process.env.DATABASE_URL,
]);
let browser, context, page;
let passed = 0;
let currentCheck = 'browser initialization';
let currentScenario = '';

function scrub(value) {
  let result = stripVTControlCharacters(String(value ?? ''));
  for (const secret of redactions) {
    if (secret) result = result.split(secret).join('[redacted]');
  }
  return result
    .replace(/\bab_[A-Za-z0-9_-]{43}\b/g, '[redacted token]')
    .replace(
      /@fastify(?:%2F|\/)session(?:%3A|:)v1\.[A-Za-z0-9_.%+-]+/gi,
      '[redacted session]',
    )
    .replace(
      /\b(authorization|set-cookie|cookie|x-csrf-token)\s*[:=]\s*[^\r\n]+/gi,
      '$1: [redacted]',
    )
    .replace(
      /("(?:password|csrf_token)"\s*:\s*)"[^"\r\n]*"/gi,
      '$1"[redacted]"',
    );
}

async function reportFailure(caught) {
  // Error call logs can contain values passed to fill/expect; redact before output.
  for (const active of contexts) {
    try {
      for (const cookie of await active.cookies()) {
        redactions.add(cookie.value);
        redactions.add(encodeURIComponent(cookie.value));
      }
    } catch {
      /* Closed contexts contain no usable diagnostic state. */
    }
  }
  const name = typeof caught?.name === 'string' ? caught.name : 'Error';
  const message = scrub(caught?.message ?? caught);
  const stack = scrub(caught?.stack ?? '');
  const axeDetails = caught?.axeDiagnostics
    ? scrub(JSON.stringify(caught.axeDiagnostics, null, 2))
    : '';
  const geometryDetails = caught?.geometryDiagnostics
    ? scrub(JSON.stringify(caught.geometryDiagnostics, null, 2))
    : '';
  const lines = stack
    .split('\n')
    .filter((line) => /interface-assertions\.mjs:\d+:\d+/.test(line))
    .slice(0, 4);
  const detail =
    typeof caught?.safeDetail === 'string' &&
    /^[a-z0-9,-]+$/.test(caught.safeDetail)
      ? ` (${caught.safeDetail})`
      : '';
  console.error(
    `FAIL ${currentCheck}${currentScenario ? ` [${currentScenario}]` : ''}${detail}`,
  );
  console.error(
    `${scrub(name)}: ${message.slice(0, 3_000)}${message.length > 3_000 ? '\n[diagnostic truncated]' : ''}`,
  );
  if (lines.length > 0) console.error(lines.join('\n'));
  if (axeDetails) {
    console.error(
      `Axe node diagnostics:\n${axeDetails.slice(0, 8_000)}${axeDetails.length > 8_000 ? '\n[additional node details in private failure.log]' : ''}`,
    );
  }
  if (geometryDetails) {
    console.error(
      `Overflow geometry at assertion:\n${geometryDetails.slice(0, 8_000)}${geometryDetails.length > 8_000 ? '\n[additional geometry in private failure.log]' : ''}`,
    );
  }
  const log = join(fixture.screenshotDir, 'failure.log');
  await writeFile(
    log,
    `${currentCheck}\n${currentScenario}\n${stack || `${name}: ${message}`}\n${axeDetails ? `\nAxe node diagnostics:\n${axeDetails}\n` : ''}${geometryDetails ? `\nOverflow geometry at assertion:\n${geometryDetails}\n` : ''}`,
    { mode: 0o600 },
  )
    .then(() => chmod(log, 0o600))
    .catch(() => {});
  if (page && !page.isClosed()) {
    const path = join(fixture.screenshotDir, 'failure.png');
    await page
      .screenshot({
        path,
        fullPage: true,
        animations: 'disabled',
        mask: [
          page.getByTestId('login-username'),
          page.getByTestId('login-password'),
        ],
      })
      .then(() => chmod(path, 0o600))
      .catch(() => {});
  }
}

async function check(
  name,
  operation,
  { responsive = false, networkFree = false } = {},
) {
  if (focused && !responsive) return;
  currentCheck = name;
  currentScenario = '';
  if (!networkFree) await paceApiTraffic();
  await operation();
  passed += 1;
  console.log(`PASS ${name}`);
}
function recordApiRequest() {
  runtime.apiRequests.push(Date.now());
}
async function paceApiTraffic() {
  // Keep the longer real-browser suite below the production 300/minute limit.
  // Leave headroom for concurrent component reads and API calls inside a group.
  while (true) {
    const now = Date.now();
    runtime.apiRequests = runtime.apiRequests.filter(
      (time) => time > now - 60_000,
    );
    if (runtime.apiRequests.length <= 125) return;
    const wait = Math.max(50, runtime.apiRequests[0] + 60_050 - now);
    await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 15_000)));
  }
}
function observe(target) {
  target.on('pageerror', () => {
    runtime.pageErrors += 1;
  });
  target.on('console', (message) => {
    if (message.type() !== 'error' || runtime.expectedCsp) return;
    // Expected HTTP denials are checked through their UI or API response below.
    if (
      /Failed to load resource:.*(?:401|403|404|409|429|503)/.test(
        message.text(),
      )
    )
      return;
    // Playwright WebKit temporarily appends an inline stylesheet during a
    // screenshot. Production CSP still rejects it.
    if (
      browserType === webkit &&
      runtime.capturingScreenshot &&
      message.text() ===
        "Refused to apply a stylesheet because its hash, its nonce, or 'unsafe-inline' does not appear in the style-src directive of the Content Security Policy."
    )
      return;
    runtime.consoleErrors.push(message.text());
  });
  target.on('response', (response) => {
    if (
      response.status() >= 400 &&
      ['script', 'stylesheet', 'font', 'image'].includes(
        response.request().resourceType(),
      )
    )
      runtime.failedAssets += 1;
    if (
      ['/api/v1/auth/csrf', '/api/v1/auth/login'].includes(
        new URL(response.url()).pathname,
      )
    ) {
      void response
        .json()
        .then((body) => {
          if (typeof body?.csrf_token === 'string')
            redactions.add(body.csrf_token);
        })
        .catch(() => {});
    }
  });
  target.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin === fixture.origin && url.pathname.startsWith('/api/v1/'))
      recordApiRequest();
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      url.origin !== fixture.origin
    )
      runtime.externalRequests += 1;
  });
}
async function newContext(options = {}) {
  const created = await browser.newContext({
    locale: 'fr-FR',
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    viewport: { width: 1440, height: 960 },
    ...options,
  });
  contexts.push(created);
  created.setDefaultTimeout(15_000);
  await created.addInitScript(() => {
    window.__protectedPaints = [];
    window.__cspEvents = [];
    document.addEventListener('securitypolicyviolation', (event) =>
      window.__cspEvents.push(event.effectiveDirective),
    );
    new MutationObserver(() => {
      if (
        document.querySelector('[data-testid="protected-shell"]') &&
        window.__protectedPaints.length < 100
      )
        window.__protectedPaints.push({
          locale: document.documentElement.lang,
          theme: document.documentElement.dataset.theme,
          preference: document.documentElement.dataset.themePreference,
        });
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  return created;
}
async function display(locale, theme) {
  currentScenario = [locale ?? 'current locale', theme ?? 'current theme'].join(
    '/',
  );
  if (locale !== undefined)
    await page.getByTestId('locale-select').selectOption(locale);
  if (theme !== undefined)
    await page.getByTestId('theme-select').selectOption(theme);
  if (locale !== undefined)
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
  if (theme !== undefined) {
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme-preference',
      theme,
    );
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      theme === 'system' ? 'dark' : theme,
    );
  }
}
async function noOverflow() {
  // Media-query layout may still reflect the previous viewport until the next paint.
  await frames();
  const geometry = await page.evaluate(() => {
    const root = document.documentElement;
    const result = {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      rootScrollWidth: root.scrollWidth,
      rootFont: getComputedStyle(root).fontSize,
    };
    if (root.scrollWidth <= window.innerWidth + 1) return result;
    const elements = Array.from(document.querySelectorAll('body *'))
      .flatMap((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (
          !rect.width ||
          !rect.height ||
          style.display === 'none' ||
          style.visibility === 'hidden'
        )
          return [];
        const outsideViewport =
          rect.right > window.innerWidth + 1 || rect.left < -1;
        const internalOverflow = element.scrollWidth > element.clientWidth + 1;
        if (!outsideViewport && !internalOverflow) return [];
        return [
          {
            tag: element.tagName,
            id: element.id,
            testId: element.getAttribute('data-testid'),
            class: element.getAttribute('class'),
            rect: rect.toJSON(),
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
            outsideViewport,
            internalOverflow,
            font: style.font,
            display: style.display,
            width: style.width,
            minWidth: style.minWidth,
            maxWidth: style.maxWidth,
            flex: style.flex,
            flexWrap: style.flexWrap,
            gap: style.gap,
            whiteSpace: style.whiteSpace,
            overflowWrap: style.overflowWrap,
            overflowX: style.overflowX,
          },
        ];
      })
      .sort((left, right) => right.rect.right - left.rect.right)
      .slice(0, 40);
    return { ...result, elements };
  });
  if (geometry.rootScrollWidth <= geometry.viewport.width + 1) return;
  const caught = new assert.AssertionError({
    message: 'the document must reflow without horizontal overflow',
    actual: geometry.rootScrollWidth,
    expected: geometry.viewport.width + 1,
    operator: '<=',
    stackStartFn: noOverflow,
  });
  caught.geometryDiagnostics = geometry;
  // Capture before a surrounding finally block restores the original font size.
  const path = join(fixture.screenshotDir, 'failure-at-assertion.png');
  await page
    .screenshot({
      path,
      fullPage: false,
      animations: 'disabled',
      mask: [
        page.getByTestId('login-username'),
        page.getByTestId('login-password'),
      ],
    })
    .then(() => chmod(path, 0o600))
    .catch(() => {});
  throw caught;
}
async function scan(scope, locale, theme) {
  // Attribute changes precede paint; let Axe snapshot the completed render state.
  await frames();
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  const ids = result.violations.map((violation) => violation.id).sort();
  accessibility.push({
    scope,
    locale,
    theme,
    viewport: page.viewportSize(),
    violations: ids,
    incomplete: result.incomplete.map((item) => item.id).sort(),
  });
  if (ids.length > 0) {
    const axeDiagnostics = [];
    const dataFields = [
      'fgColor',
      'bgColor',
      'shadowColor',
      'contrastRatio',
      'expectedContrastRatio',
      'fontSize',
      'fontWeight',
      'messageKey',
      'missingData',
    ];
    for (const violation of result.violations) {
      for (const node of violation.nodes.slice(0, 20)) {
        const checks = [...node.any, ...node.all, ...node.none].map(
          (check) => ({
            id: check.id,
            message: check.message,
            data:
              check.data && typeof check.data === 'object'
                ? Object.fromEntries(
                    dataFields
                      .filter((key) => Object.hasOwn(check.data, key))
                      .map((key) => [key, check.data[key]]),
                  )
                : null,
            relatedTargets: (check.relatedNodes ?? []).map(
              (related) => related.target,
            ),
          }),
        );
        const selector =
          node.target.length === 1 && typeof node.target[0] === 'string'
            ? node.target[0]
            : null;
        const computed = selector
          ? await page
              .locator(selector)
              .first()
              .evaluate((element) => {
                const style = getComputedStyle(element);
                const backgrounds = [];
                for (
                  let ancestor = element;
                  ancestor && backgrounds.length < 12;
                  ancestor = ancestor.parentElement
                ) {
                  const current = getComputedStyle(ancestor);
                  backgrounds.push({
                    tag: ancestor.tagName,
                    id: ancestor.id,
                    color: current.color,
                    background: current.backgroundColor,
                    opacity: current.opacity,
                  });
                }
                return {
                  foreground: style.color,
                  background: style.backgroundColor,
                  fontSize: style.fontSize,
                  fontWeight: style.fontWeight,
                  transitionProperty: style.transitionProperty,
                  transitionDuration: style.transitionDuration,
                  animations: element.getAnimations().map((animation) => ({
                    type: animation.constructor.name,
                    property: animation.transitionProperty,
                    playState: animation.playState,
                    currentTime: animation.currentTime,
                    endTime: animation.effect?.getComputedTiming().endTime,
                  })),
                  backgrounds,
                };
              })
              .catch(() => ({ unavailable: true }))
          : { unavailable: true };
        // Deliberately omit node.html, element text and every input property/value.
        axeDiagnostics.push({
          rule: violation.id,
          target: node.target,
          failureSummary: node.failureSummary,
          checks,
          computed,
        });
      }
    }
    throw Object.assign(new Error('Accessibility assertions failed'), {
      safeDetail: ids.join(','),
      axeDiagnostics,
    });
  }
}
async function screenshot(name) {
  runtime.capturingScreenshot = true;
  try {
    await page.screenshot({
      path: join(fixture.screenshotDir, name),
      fullPage: true,
      animations: 'disabled',
    });
    // Let WebKit deliver screenshot-related diagnostics before disarming.
    if (browserType === webkit) await frames();
  } finally {
    runtime.capturingScreenshot = false;
  }
}
async function navigate(hash) {
  await page.evaluate((value) => {
    window.location.hash = value;
  }, hash);
  await expect(page.getByTestId('protected-shell')).toBeVisible();
}
async function settings() {
  await navigate('#settings');
  await expect(page.getByTestId('timezone-input')).toBeVisible();
}
const deliveryLedger = {
  failedEmail: 'e0000000-0000-4000-8000-000000000024',
  deadLetterTelegram: 'e0000000-0000-4000-8000-000000000025',
  sentEmail: 'e0000000-0000-4000-8000-000000000026',
  pendingEmail: 'e0000000-0000-4000-8000-000000000027',
};
async function requestDeliveryLedgerPhase(phase) {
  if (!fixture.deliveryLedgerRequestPath || !fixture.deliveryLedgerReadyPath)
    throw new Error(
      'Browser fixture does not expose the delivery ledger phases.',
    );
  rmSync(fixture.deliveryLedgerReadyPath, { force: true });
  await writeFile(
    fixture.deliveryLedgerRequestPath,
    JSON.stringify({ phase }),
    { mode: 0o600 },
  );
  const deadline = Date.now() + 240_000;
  for (;;) {
    const ready = await stat(fixture.deliveryLedgerReadyPath).then(
      () => true,
      () => false,
    );
    if (ready) return;
    if (Date.now() > deadline)
      throw new Error(`Timed out waiting for delivery ledger phase ${phase}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
async function apiPreferences() {
  recordApiRequest();
  const response = await context.request.get(
    `${fixture.origin}/api/v1/preferences`,
  );
  assert.equal(response.status(), 200);
  return (await response.json()).preferences;
}
async function apiChange(patch) {
  const current = await apiPreferences();
  recordApiRequest();
  const csrf = await context.request.get(`${fixture.origin}/api/v1/auth/csrf`);
  assert.equal(csrf.status(), 200);
  recordApiRequest();
  const response = await context.request.patch(
    `${fixture.origin}/api/v1/preferences`,
    {
      headers: {
        'x-csrf-token': (await csrf.json()).csrf_token,
        'if-match': `"${current.version}"`,
        origin: fixture.origin,
      },
      data: patch,
    },
  );
  assert.equal(response.status(), 200);
  return (await response.json()).preferences;
}
let coreCsrf = null;
async function coreApi(method, path, body, version) {
  const headers = { origin: fixture.origin };
  if (method !== 'GET') {
    if (!coreCsrf) {
      recordApiRequest();
      const csrf = await context.request.get(
        `${fixture.origin}/api/v1/auth/csrf`,
      );
      assert.equal(csrf.status(), 200);
      coreCsrf = (await csrf.json()).csrf_token;
      redactions.add(coreCsrf);
    }
    headers['x-csrf-token'] = coreCsrf;
    if (method === 'POST' || method === 'PUT' || method === 'DELETE')
      headers['idempotency-key'] = globalThis.crypto.randomUUID();
    if (version !== undefined) headers['if-match'] = `"${version}"`;
  }
  recordApiRequest();
  const response = await context.request.fetch(
    `${fixture.origin}/api/v1${path}`,
    {
      method,
      headers,
      ...(body === undefined ? {} : { data: body }),
    },
  );
  assert.ok(
    response.ok(),
    `Core browser fixture ${method} must succeed (${response.status()})`,
  );
  return response.json();
}
async function agentQuestion(path, body, version) {
  recordApiRequest();
  const response = await fetch(`${fixture.origin}/api/v1${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${fixture.agentToken}`,
      'content-type': 'application/json',
      'idempotency-key': globalThis.crypto.randomUUID(),
      ...(version === undefined ? {} : { 'if-match': `"${version}"` }),
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, 201, 'The named agent can ask the owner');
  return response.json();
}
async function taskDetail(id) {
  await page.getByTestId(`task-row-${id}`).click();
  await expect(page.getByTestId('task-edit-form')).toBeVisible();
}
async function backToTasks() {
  await page.locator('.task-detail > button.back-link').click();
  await expect(page.getByTestId('task-lifecycle-filter')).toBeVisible();
}
async function scanCurrent(scope) {
  await scan(
    scope,
    await page.locator('html').getAttribute('lang'),
    await page.locator('html').getAttribute('data-theme'),
  );
}
async function save() {
  await page.getByTestId('settings-save').click();
  await expect(page.getByTestId('preferences-saved')).toBeVisible();
}
async function frames() {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}
async function signIn(target = page) {
  try {
    await target.getByTestId('login-username').fill(fixture.username);
    await target.getByTestId('login-password').fill(fixture.password);
  } catch {
    throw new Error('Credential controls were unavailable');
  }
  await target.getByTestId('login-submit').click();
  await expect(target.getByTestId('protected-shell')).toBeVisible();
}
async function selectedLabelsFit() {
  for (const id of ['locale-select', 'theme-select']) {
    const measurement = await page.getByTestId(id).evaluate((select) => {
      const style = getComputedStyle(select);
      const context = document.createElement('canvas').getContext('2d');
      context.font = style.font;
      return {
        available:
          select.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
        required: context.measureText(select.selectedOptions[0].text).width,
      };
    });
    assert.ok(
      measurement.available + 1 >= measurement.required,
      'the selected label must fit its usable content width',
    );
  }
}
async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Expected controlled request did not arrive')),
          15_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Read-only durability evidence against only this disposable browser database. */
function executionSnapshot(taskId, projectId = fixture.executionProjectId) {
  if (
    process.env.ARKEBRAID_BROWSER_DATABASE !== '1' ||
    !/^arkebraid-browser-[0-9a-f]{10}_default$/.test(fixture.dockerNetwork) ||
    !/^[0-9a-f-]{36}$/.test(taskId) ||
    !/^[0-9a-f-]{36}$/.test(projectId)
  )
    throw new Error('Execution evidence requires the private browser driver.');
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '--network',
      fixture.dockerNetwork,
      '--label',
      `com.docker.compose.project=${fixture.dockerNetwork.slice(0, -8)}`,
      '--label',
      'com.docker.compose.service=browser-evidence',
      '--env',
      'DATABASE_URL',
      'arkebraid:test-runtime-build',
      'node',
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict';
       import {createDatabase,INITIAL_WORKSPACE_ID} from './packages/db/dist/index.js';
       const url=new URL(process.env.DATABASE_URL);
       assert.equal(url.hostname,'postgres'); assert.equal(url.username,'arkebraid_browser');
       assert.equal(url.pathname,'/arkebraid_browser');
       let input=''; for await(const chunk of process.stdin) input+=chunk;
       const f=JSON.parse(input), d=createDatabase(process.env.DATABASE_URL);
       try {
         const task=await d.pool.query('SELECT id,project_id,lifecycle,assignee_id,version FROM tasks WHERE workspace_id=$1 AND id=$2 AND project_id=ANY($3::uuid[])',
           [INITIAL_WORKSPACE_ID,f.taskId,f.projects]);
         assert.equal(task.rowCount,1);
         const args=[INITIAL_WORKSPACE_ID,task.rows[0].project_id,f.taskId];
         const claims=await d.pool.query('SELECT generation,principal_id,state,recovery_reason,recovered_by_id FROM claims WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 ORDER BY acquired_at,generation',args);
         const completions=await d.pool.query('SELECT id,generation,author_id,result FROM task_completions WHERE workspace_id=$1 AND project_id=$2 AND task_id=$3 ORDER BY created_at,id',args);
         const audit=await d.pool.query('SELECT event,metadata FROM activity_log WHERE workspace_id=$1 AND subject_id=$2 ORDER BY created_at,id',[INITIAL_WORKSPACE_ID,f.taskId]);
         const ledger=await d.pool.query('SELECT operation FROM idempotency_records WHERE workspace_id=$1 AND project_id=$2 AND resource_id=$3 ORDER BY operation,key_hash',args);
         process.stdout.write(JSON.stringify({task:task.rows[0],claims:claims.rows,completions:completions.rows,audit:audit.rows,ledger:ledger.rows}));
       } finally {await d.close();}`,
    ],
    {
      input: JSON.stringify({
        taskId,
        projects: [
          projectId,
          fixture.pausedProjectId,
          fixture.archivedProjectId,
        ],
      }),
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error('Private execution durability inspection failed.');
  return JSON.parse(result.stdout);
}

/**
 * Schedules the real reminder pass against only this disposable browser
 * database, using the same private-driver guards as executionSnapshot.
 * The pass is the production domain code, not a direct insert, so the helper
 * exercises the same candidate, opt-in and occurrence rules the worker uses.
 */
function scheduleDueReminder(taskId, projectId) {
  if (
    process.env.ARKEBRAID_BROWSER_DATABASE !== '1' ||
    !/^arkebraid-browser-[0-9a-f]{10}_default$/.test(fixture.dockerNetwork) ||
    !/^[0-9a-f-]{36}$/.test(taskId) ||
    !/^[0-9a-f-]{36}$/.test(projectId)
  )
    throw new Error('Reminder evidence requires the private browser driver.');
  const result = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '-i',
      '--network',
      fixture.dockerNetwork,
      '--label',
      `com.docker.compose.project=${fixture.dockerNetwork.slice(0, -8)}`,
      '--label',
      'com.docker.compose.service=browser-reminder',
      '--env',
      'DATABASE_URL',
      'arkebraid:test-runtime-build',
      'node',
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict';
       import {createDatabase,INITIAL_WORKSPACE_ID} from './packages/db/dist/index.js';
       import {runReminderPass} from './packages/domain/dist/index.js';
       const url=new URL(process.env.DATABASE_URL);
       assert.equal(url.hostname,'postgres'); assert.equal(url.username,'arkebraid_browser');
       assert.equal(url.pathname,'/arkebraid_browser');
       let input=''; for await(const chunk of process.stdin) input+=chunk;
       const f=JSON.parse(input), d=createDatabase(process.env.DATABASE_URL);
       try {
         const task=await d.pool.query('SELECT id,project_id,assignee_id,lifecycle,version FROM tasks WHERE workspace_id=$1 AND id=$2 AND project_id=ANY($3::uuid[])',
           [INITIAL_WORKSPACE_ID,f.taskId,f.projects]);
         assert.equal(task.rowCount,1);
         assert.equal(task.rows[0].assignee_id,f.ownerId);
         assert.ok(task.rows[0].lifecycle==='open'||task.rows[0].lifecycle==='in_progress');
         const result=await runReminderPass(d.pool,{limits:{recipients:1,recipientPages:1,perKind:4,total:8}});
         const occurrence=await d.pool.query('SELECT notification_id FROM reminder_occurrences WHERE workspace_id=$1 AND project_id=$2 AND recipient_id=$3 AND kind=$4 AND subject_id=$5',
           [INITIAL_WORKSPACE_ID,task.rows[0].project_id,f.ownerId,'due_tasks',f.taskId]);
         assert.equal(occurrence.rowCount,1);
         process.stdout.write(JSON.stringify({emitted:result.emitted,notificationId:occurrence.rows[0].notification_id}));
       } finally {await d.close();}`,
    ],
    {
      input: JSON.stringify({
        taskId,
        projectId,
        ownerId: fixture.ownerId,
        projects: [projectId],
      }),
      encoding: 'utf8',
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error('Private reminder scheduling inspection failed.');
  return JSON.parse(result.stdout);
}

async function openExecutionTask(id, projectId = fixture.executionProjectId) {
  await settings();
  await navigate(`#projects/${projectId}`);
  const back = page.locator('.task-detail > button.back-link:visible');
  const filter = page.getByTestId('task-lifecycle-filter');
  const visibleFilter = page.locator(
    '[data-testid="task-lifecycle-filter"]:visible',
  );
  await expect(back.or(visibleFilter).first()).toBeVisible();
  if (await back.isVisible()) await backToTasks();
  await expect(filter).toBeVisible();
  await page.getByTestId('task-lifecycle-filter').selectOption('');
  await page.getByTestId('task-assignee-filter').selectOption('');
  await page.getByTestId('task-trash-filter').selectOption('false');
  await page.getByTestId(`task-row-${id}`).click();
  await expect(page.locator('.task-detail-title')).toBeVisible();
}

const executionTask = (title, extra = {}) =>
  coreApi('POST', '/tasks', {
    project_id: fixture.executionProjectId,
    title,
    ...extra,
  });
const freshExecution = (id) => coreApi('GET', `/tasks/${id}`);
const commandPath = (id, action) => `/api/v1/tasks/${id}/${action}`;
const commandResponse = (id, action, target = page) =>
  target.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === commandPath(id, action) &&
      response.request().method() === 'POST',
  );
const detailResponse = (id) =>
  page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1/tasks/${id}` &&
      response.request().method() === 'GET' &&
      response.status() === 200,
  );
function requestIntent(request) {
  return {
    key: request.headers()['idempotency-key'],
    version: request.headers()['if-match'],
    body: request.postDataJSON(),
  };
}
const submitted = (response) => requestIntent(response.request());
const kanbanColumn = (lifecycle, target = page) =>
  target.getByTestId(`kanban-column-${lifecycle}`);
const kanbanJump = (lifecycle) => page.getByTestId(`kanban-jump-${lifecycle}`);
const kanbanCard = (id, target = page) =>
  target.getByTestId(`kanban-card-${id}`);
const kanbanHandle = (id, target = page) =>
  target.getByTestId(`kanban-drag-${id}`);
const kanbanIds = (lifecycle, target = page) =>
  kanbanColumn(lifecycle, target)
    .locator('[data-testid^="kanban-card-"]')
    .evaluateAll((cards) =>
      cards.map((card) => card.getAttribute('data-testid').slice(12)),
    );
async function openKanban(projectId, target = page) {
  if (target === page) await navigate(`#projects/${projectId}`);
  else
    await target.goto(`${fixture.origin}/#projects/${projectId}`, {
      waitUntil: 'domcontentloaded',
    });
  await target.getByTestId('task-surface').selectOption('board');
  await expect(target.getByTestId('kanban-board')).toBeVisible();
  await expect(target.getByTestId('kanban-sort')).toHaveValue('manual');
}
async function kanbanAction(task, name) {
  await kanbanCard(task.id).getByTestId(`kanban-actions-${task.id}`).click();
  await kanbanCard(task.id).getByTestId(`kanban-${name}`).click();
}
async function verifyKanbanWrite(response, previous) {
  assert.equal(response.status(), 200);
  assert.equal(submitted(response).version, `"${previous.version}"`);
  assert.equal(response.headers()['idempotency-replayed'], 'false');
  const changed = await response.json();
  const persisted = await freshExecution(previous.id);
  assert.equal(changed.id, previous.id);
  assert.equal(persisted.number, previous.number);
  assert.equal(persisted.version, previous.version + 1);
  assert.deepEqual(persisted, changed);
  return persisted;
}
const manualTaskIds = async (projectId) =>
  (
    await coreApi('GET', `/tasks?project_id=${projectId}&sort=manual`)
  ).tasks.map((task) => task.id);
async function targetCentre(locator) {
  const box = await locator.boundingBox();
  assert.ok(
    box && box.width > 0 && box.height > 0,
    'A drag target must have a rendered hit area',
  );
  return [box.x + box.width / 2, box.y + box.height / 2];
}
async function kanbanColumnInView(lifecycle) {
  return kanbanColumn(lifecycle).evaluate((column) => {
    const viewport = column.closest('[data-testid="kanban-board"]');
    const board = viewport.getBoundingClientRect();
    const lane = column.getBoundingClientRect();
    return lane.left >= board.left - 1 && lane.right <= board.right + 1;
  });
}

async function assertMinimumTarget(locator) {
  const box = await locator.boundingBox();
  assert.ok(box && box.width >= 44 && box.height >= 44);
}
async function assertModalFocusBoundary(dialog, back) {
  const last = dialog
    .locator('button:visible:not([disabled]), summary:visible, a[href]:visible')
    .last();
  await back.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(back).toBeFocused();
}
async function touchDrag(touchContext, touchPage, handle, destination) {
  await handle.scrollIntoViewIfNeeded();
  const [startX, startY] = await targetCentre(handle);
  const [endX, endY] = await targetCentre(destination);
  const cdp = await touchContext.newCDPSession(touchPage);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: startX, y: startY }],
  });
  try {
    // Hold past the board's 250 ms touch activation threshold.
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (let step = 1; step <= 10; step++)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            x: startX + ((endX - startX) * step) / 10,
            y: startY + ((endY - startY) * step) / 10,
          },
        ],
      });
    await expect(destination).toHaveAttribute('data-current', 'true');
  } finally {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
    await cdp.detach();
  }
}
async function executionClick(id, action, testId, status = 200) {
  const changed = commandResponse(id, action);
  const current = detailResponse(id);
  await page.getByTestId(testId).click();
  const response = await changed;
  assert.equal(response.status(), status);
  await current;
  await expect(page.locator('.task-detail-title')).toBeVisible();
  return {
    response,
    value: await response.json(),
    intent: submitted(response),
  };
}
async function executionMatrix(scope, screenshotName) {
  for (const [index, locale] of locales.entries())
    for (const theme of ['light', 'dark']) {
      // Compact task detail is modal. Use the wide layout to interact with
      // the shell preferences, then resize the same detail for the audit.
      await page.setViewportSize({ width: 1280, height: 900 });
      await display(locale, theme);
      await page.setViewportSize({
        width: index % 2 ? 390 : 1280,
        height: 900,
      });
      await noOverflow();
      await scanCurrent(scope);
      if (
        (locale === 'en' && theme === 'light') ||
        (locale === 'fr' && theme === 'dark')
      )
        await screenshot(
          `${screenshotName}-${locale === 'en' ? 'desktop' : 'phone'}-${locale}-${theme}.png`,
        );
    }
}

try {
  await mkdir(fixture.screenshotDir, { recursive: true, mode: 0o700 });
  browser = await browserType.launch({ headless: true });
  context = await newContext();
  page = await context.newPage();
  observe(page);
  const initial = await page.goto(fixture.origin, {
    waitUntil: 'domcontentloaded',
  });
  assert.equal(initial.status(), 200);

  await check(
    'English defaults ignore French browser language and system theme follows the OS',
    async () => {
      await expect(page.getByTestId('login-submit')).toBeVisible();
      assert.equal(await page.evaluate(() => navigator.language), 'fr-FR');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.locator('html')).toHaveAttribute(
        'data-theme-preference',
        'system',
      );
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Sign in',
      );
      await page.emulateMedia({ colorScheme: 'light' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await page.emulateMedia({ colorScheme: 'dark' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    },
  );
  await check(
    'login labels, validation and drafts remain usable in all four locales and three themes',
    async () => {
      await page.getByTestId('login-submit').click();
      const draftLogin = 'draft@example.test',
        draftPassword = '  Unchanged e\u0301 😀 password  ';
      await page.getByTestId('login-username').fill(draftLogin);
      await page.getByTestId('login-password').fill(draftPassword);
      await page
        .getByTestId('login-username')
        .evaluate((input) => input.setSelectionRange(2, 7));
      for (const locale of locales)
        for (const theme of themes) {
          await display(locale, theme);
          await expect(
            page.getByLabel(text[locale].login, { exact: true }),
          ).toHaveValue(draftLogin);
          await expect(
            page.getByLabel(text[locale].password, { exact: true }),
          ).toHaveValue(draftPassword);
          await expect(
            page.getByRole('button', {
              name: text[locale].submit,
              exact: true,
            }),
          ).toBeVisible();
          await expect(
            page.getByRole('combobox', {
              name: text[locale].language,
              exact: true,
            }),
          ).toBeVisible();
          await expect(
            page.getByRole('combobox', {
              name: text[locale].theme,
              exact: true,
            }),
          ).toBeVisible();
          await expect(page.getByRole('alert')).toContainText(
            text[locale].validation,
          );
          assert.deepEqual(
            await page
              .getByTestId('login-username')
              .evaluate((input) => [input.selectionStart, input.selectionEnd]),
            [2, 7],
          );
          await noOverflow();
          await scan('login', locale, theme);
        }
      await display('en', 'light');
      await page.setViewportSize({ width: 390, height: 844 });
      await screenshot('login-phone-en-light.png');
      await page.setViewportSize({ width: 1440, height: 960 });
    },
  );
  await check(
    'owner login adopts authoritative profile preferences before protected content appears',
    async () => {
      await display('fr', 'dark');
      await page.evaluate(() => {
        window.__protectedPaints = [];
      });
      await signIn();
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.locator('html')).toHaveAttribute(
        'data-theme-preference',
        'system',
      );
      await expect(
        page.getByTestId(`project-card-${fixture.projectId}`),
      ).toBeVisible();
      await frames();
      const paints = await page.evaluate(() => window.__protectedPaints);
      assert.ok(paints.length > 0);
      assert.ok(
        paints.every(
          (value) =>
            value.locale === 'en' &&
            value.theme === 'dark' &&
            value.preference === 'system',
        ),
      );
    },
  );
  await check(
    'project pagination retains every fixture and user-authored markup stays literal',
    async () => {
      const cards = page.locator('[data-testid^="project-card-"]');
      await expect(cards).toHaveCount(25);
      await page.getByTestId('project-load-more').click();
      await expect(cards).toHaveCount(27);
      await expect(page.getByTestId('project-load-more')).toHaveCount(0);
      await page.getByTestId(`project-card-${fixture.projectId}`).click();
      await expect(page.locator('#page-title')).toHaveText(fixture.projectName);
      assert.equal(await page.locator('#page-title em').count(), 0);
      await expect(page.getByTestId('project-detail')).toContainText(
        'Gemeinsam planen. Claridad para cada paso.',
      );
    },
  );
  await check(
    'selected project and translated controls survive the complete locale/theme accessibility matrix',
    async () => {
      for (const locale of locales)
        for (const theme of themes) {
          await display(locale, theme);
          assert.equal(
            new URL(page.url()).hash,
            `#projects/${fixture.projectId}`,
          );
          await expect(page.locator('#page-title')).toHaveText(
            fixture.projectName,
          );
          await expect(
            page.getByRole('combobox', {
              name: text[locale].language,
              exact: true,
            }),
          ).toBeVisible();
          await expect(
            page.getByRole('combobox', {
              name: text[locale].theme,
              exact: true,
            }),
          ).toBeVisible();
          await expect(page.getByTestId('nav-projects')).toHaveText(
            text[locale].projects,
          );
          await expect(page.getByTestId('nav-settings')).toContainText(
            text[locale].settings,
          );
          await noOverflow();
          await scan('project', locale, theme);
          if (locale === 'en' && ['light', 'dark'].includes(theme))
            await screenshot(`project-desktop-en-${theme}.png`);
        }
    },
  );
  await check(
    'settings preserve the timezone draft and text selection while language and theme preview changes',
    async () => {
      await settings();
      await page.getByTestId('timezone-input').fill('Europe/Berlin');
      await page
        .getByTestId('timezone-input')
        .evaluate((input) => input.setSelectionRange(0, 6));
      for (const locale of locales) {
        await display(locale, 'dark');
        await expect(
          page.getByLabel(text[locale].timezone, { exact: true }),
        ).toHaveValue('Europe/Berlin');
        assert.deepEqual(
          await page
            .getByTestId('timezone-input')
            .evaluate((input) => [input.selectionStart, input.selectionEnd]),
          [0, 6],
        );
      }
      await display('de', 'dark');
      await save();
      const saved = await apiPreferences();
      assert.equal(saved.locale, 'de');
      assert.equal(saved.theme, 'dark');
      assert.equal(saved.timezone, 'Europe/Berlin');
    },
  );
  await check(
    'invalid timezone errors are localized without changing the saved profile',
    async () => {
      const before = await apiPreferences();
      await page.getByTestId('timezone-input').fill('Mars/Olympus');
      for (const locale of locales) {
        await display(locale);
        await page.getByTestId('settings-save').click();
        await expect(page.getByRole('alert')).toContainText(
          text[locale].invalidTimezone,
        );
      }
      assert.deepEqual(await apiPreferences(), before);
      await page.getByTestId('timezone-input').fill('Europe/Berlin');
    },
  );
  await check(
    'saved server appearance controls the first protected paint despite contradictory browser hints',
    async () => {
      await apiChange({
        locale: 'de',
        theme: 'dark',
        timezone: 'Europe/Berlin',
      });
      await page.evaluate(() => {
        localStorage.setItem('arkebraid.locale', 'es');
        localStorage.setItem('arkebraid.theme', 'light');
      });
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const handler = async (route) => {
        if (route.request().method() === 'GET') {
          await gate;
        }
        await route.continue();
      };
      await page.route('**/api/v1/preferences', handler);
      try {
        const pending = page.waitForRequest(
          (request) =>
            new URL(request.url()).pathname === '/api/v1/preferences' &&
            request.method() === 'GET',
        );
        await page.reload({ waitUntil: 'domcontentloaded' });
        await pending;
        await expect(page.getByTestId('session-gate')).toBeVisible();
        await expect(page.getByTestId('protected-shell')).toHaveCount(0);
        release();
        await expect(page.getByTestId('protected-shell')).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
        await expect(page.locator('html')).toHaveAttribute(
          'data-theme',
          'dark',
        );
        await frames();
        const paints = await page.evaluate(() => window.__protectedPaints);
        assert.ok(paints.length > 0);
        assert.ok(
          paints.every(
            (value) =>
              value.locale === 'de' &&
              value.theme === 'dark' &&
              value.preference === 'dark',
          ),
        );
      } finally {
        release();
        await page.unroute('**/api/v1/preferences', handler);
      }
      await settings();
      await expect(page.getByTestId('timezone-input')).toHaveValue(
        'Europe/Berlin',
      );
    },
  );
  await check(
    'a fresh browser context restores the same saved profile without another login',
    async () => {
      const restored = await newContext({
        storageState: await context.storageState(),
      });
      const restoredPage = await restored.newPage();
      observe(restoredPage);
      await restoredPage.goto(fixture.origin, {
        waitUntil: 'domcontentloaded',
      });
      await expect(restoredPage.getByTestId('protected-shell')).toBeVisible();
      await expect(restoredPage.locator('html')).toHaveAttribute('lang', 'de');
      await expect(restoredPage.locator('html')).toHaveAttribute(
        'data-theme',
        'dark',
      );
      await restored.close();
    },
  );
  await check(
    'stale settings retain the user intent and can retry or explicitly use saved values',
    async () => {
      await page.getByTestId('timezone-input').fill('Asia/Tokyo');
      await display('fr');
      await apiChange({
        locale: 'es',
        theme: 'light',
        timezone: 'America/New_York',
      });
      await page.getByTestId('settings-save').click();
      await expect(page.getByTestId('preferences-conflict')).toBeVisible();
      await expect(page.getByTestId('preferences-retry')).toBeEnabled();
      await expect(page.getByTestId('timezone-input')).toHaveValue(
        'Asia/Tokyo',
      );
      await expect(page.getByTestId('locale-select')).toHaveValue('fr');
      await page.getByTestId('preferences-retry').click();
      await expect(page.getByTestId('preferences-saved')).toBeVisible();
      const retried = await apiPreferences();
      assert.equal(retried.locale, 'fr');
      assert.equal(retried.timezone, 'Asia/Tokyo');
      await page.getByTestId('timezone-input').fill('Europe/Berlin');
      await display('es');
      await apiChange({ locale: 'en', theme: 'light', timezone: 'UTC' });
      await page.getByTestId('settings-save').click();
      await expect(page.getByTestId('preferences-conflict')).toBeVisible();
      await expect(page.getByTestId('preferences-use-saved')).toBeEnabled();
      await page.getByTestId('preferences-use-saved').click();
      await expect(page.getByTestId('preferences-conflict')).toHaveCount(0);
      await expect(page.getByTestId('timezone-input')).toHaveValue('UTC');
      await expect(page.getByTestId('locale-select')).toHaveValue('en');
      await expect(page.getByTestId('theme-select')).toHaveValue('light');
    },
  );
  await check(
    'a rejected preference save resets session state so a later login can save normally',
    async () => {
      await settings();
      await page.getByTestId('timezone-input').fill('Europe/Berlin');
      let reject = true;
      const handler = async (route) => {
        if (reject && route.request().method() === 'PATCH') {
          reject = false;
          await route.fulfill({
            status: 401,
            json: {
              error: {
                code: 'unauthenticated',
                message: 'Fixture session expired',
                request_id: 'browser-fixture',
              },
            },
          });
        } else await route.continue();
      };
      await page.route('**/api/v1/preferences', handler);
      try {
        await page.getByTestId('settings-save').click();
        await expect(page.getByTestId('login-submit')).toBeVisible();
        await signIn();
        await expect(page.getByTestId('timezone-input')).toBeVisible();
        await page.getByTestId('timezone-input').fill('Asia/Tokyo');
        await expect(page.getByTestId('settings-save')).toBeEnabled();
        await save();
        assert.equal((await apiPreferences()).timezone, 'Asia/Tokyo');
      } finally {
        await page.unroute('**/api/v1/preferences', handler);
      }
    },
  );
  await check(
    'a shared-cookie session rotation refreshes cached CSRF once and preserves the other tab draft',
    async () => {
      await settings();
      const secondTab = await context.newPage();
      observe(secondTab);
      try {
        await secondTab.goto(fixture.origin, { waitUntil: 'domcontentloaded' });
        await expect(secondTab.getByTestId('protected-shell')).toBeVisible();
        await secondTab.getByTestId('logout-button').first().click();
        await expect(secondTab.getByTestId('login-submit')).toBeVisible();
        await signIn(secondTab);
        await page.getByTestId('timezone-input').fill('Europe/Paris');
        const attempts = [];
        const observed = (response) => {
          if (
            new URL(response.url()).pathname === '/api/v1/preferences' &&
            response.request().method() === 'PATCH'
          )
            attempts.push(response.status());
        };
        page.on('response', observed);
        try {
          await save();
        } finally {
          page.off('response', observed);
        }
        assert.deepEqual(attempts, [403, 200]);
        await expect(page.getByTestId('timezone-input')).toHaveValue(
          'Europe/Paris',
        );
        assert.equal((await apiPreferences()).timezone, 'Europe/Paris');
      } finally {
        await secondTab.close();
      }
    },
  );
  await check(
    'legacy timezone presentation stays out of language-only payloads until an explicit repair',
    async () => {
      let legacy = {
        ...(await apiPreferences()),
        timezone: 'UTC',
        timezone_fallback: true,
      };
      const sent = [];
      const handler = async (route) => {
        if (route.request().method() === 'PATCH') {
          const patch = route.request().postDataJSON();
          sent.push(patch);
          legacy = {
            ...legacy,
            ...patch,
            version: legacy.version + 1,
            timezone_fallback: !Object.hasOwn(patch, 'timezone'),
          };
        }
        await route.fulfill({
          status: 200,
          headers: { etag: `"${legacy.version}"`, 'cache-control': 'no-store' },
          json: { preferences: legacy },
        });
      };
      await page.route('**/api/v1/preferences', handler);
      try {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.getByTestId('timezone-input')).toHaveValue('UTC');
        await display(legacy.locale === 'de' ? 'fr' : 'de');
        await save();
        assert.deepEqual(Object.keys(sent[0]), ['locale']);
        await page.getByTestId('timezone-input').fill('Europe/Berlin');
        await page.getByTestId('timezone-input').fill('UTC');
        await expect(page.getByTestId('settings-save')).toBeEnabled();
        await save();
        assert.equal(sent[1].timezone, 'UTC');
        assert.equal(legacy.timezone_fallback, false);
      } finally {
        await page.unroute('**/api/v1/preferences', handler);
      }
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('protected-shell')).toBeVisible();
    },
  );
  await check(
    'project loading failures use localized retry controls and recover the real list',
    async () => {
      let fail = true;
      const handler = async (route) => {
        if (fail)
          await route.fulfill({
            status: 503,
            json: {
              error: {
                code: 'service_unavailable',
                message: 'Fixture unavailable',
                request_id: 'browser-fixture',
              },
            },
          });
        else await route.continue();
      };
      await page.route('**/api/v1/projects?limit=25', handler);
      try {
        await navigate('#projects');
        await expect(page.getByTestId('projects-retry')).toBeVisible();
        for (const locale of locales) {
          await display(locale);
          await expect(page.getByRole('alert')).toContainText(
            text[locale].service,
          );
        }
        fail = false;
        await page.getByTestId('projects-retry').click();
        await expect(
          page.getByTestId(`project-card-${fixture.projectId}`),
        ).toBeVisible();
        await expect(page.getByTestId('projects-retry')).toHaveCount(0);
      } finally {
        await page.unroute('**/api/v1/projects?limit=25', handler);
      }
    },
  );
  await check(
    'mobile drawer supports keyboard focus containment, Escape and focus restoration',
    async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await display('de', 'dark');
      const open = page.getByTestId('mobile-menu-open');
      await expect(open).toHaveAccessibleName(text.de.open);
      await open.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByTestId('mobile-navigation');
      await expect(dialog).toBeVisible();
      assert.ok(await dialog.evaluate((element) => element.matches(':modal')));
      assert.ok(
        await dialog.evaluate((element) =>
          element.contains(document.activeElement),
        ),
      );
      const controls = dialog.locator('a[href], button:not([disabled])');
      const first = controls.first(),
        last = controls.last();
      await last.focus();
      await page.keyboard.press('Tab');
      await expect(first).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(last).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).not.toBeVisible();
      await expect(open).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId('mobile-menu-close')).toHaveAccessibleName(
        text.de.close,
      );
      await page.getByTestId('mobile-menu-close').click();
      await expect(open).toBeFocused();
    },
  );
  await check(
    'phone, tablet, desktop and doubled text preserve reflow and accessibility',
    async () => {
      await settings();
      for (const [name, width, height, locale, theme] of [
        ['phone', 390, 844, 'de', 'dark'],
        ['tablet', 768, 1024, 'fr', 'light'],
        ['desktop', 1440, 960, 'es', 'system'],
      ]) {
        await page.setViewportSize({ width, height });
        await display(locale, theme);
        await noOverflow();
        await scan(`settings-${name}`, locale, theme);
        await screenshot(`settings-${name}-${locale}-${theme}.png`);
      }
      const original = await page
        .locator('html')
        .evaluate((element) => getComputedStyle(element).fontSize);
      await page.locator('html').evaluate((element, size) => {
        element.style.fontSize = `${parseFloat(size) * 2}px`;
      }, original);
      try {
        await noOverflow();
        await scan('settings-text-200-percent', 'es', 'system');
        await expect(page.getByTestId('settings-save')).toBeVisible();
        await navigate(`#projects/${fixture.projectId}`);
        await expect(page.locator('#page-title')).toHaveText(
          fixture.projectName,
        );
        await display('fr', 'system');
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 960 });
          await noOverflow();
          await selectedLabelsFit();
          await scan(`project-text-200-percent-${width}`, 'fr', 'system');
        }
        await screenshot('project-phone-fr-text-200.png');
      } finally {
        await page.locator('html').evaluate((element) => {
          element.style.fontSize = '';
        });
      }
    },
  );
  await check(
    'system appearance reacts to OS changes while explicit themes remain stable',
    async () => {
      await display('en', 'system');
      await page.emulateMedia({ colorScheme: 'light' });
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await display(undefined, 'dark');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await page.emulateMedia({ colorScheme: 'dark' });
      await display(undefined, 'light');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    },
  );
  await check(
    'CSP blocks inline execution and API/static boundaries never return the application shell',
    async () => {
      const policy = initial.headers()['content-security-policy'];
      assert.ok(policy.includes("script-src 'self'"));
      assert.ok(!/script-src[^;]*'unsafe-(?:inline|eval)'/.test(policy));
      runtime.expectedCsp = true;
      try {
        await page.evaluate(() => {
          window.__inlineProbe = 0;
          const script = document.createElement('script');
          script.textContent = 'window.__inlineProbe = 1';
          document.head.appendChild(script);
        });
        await page.waitForFunction(() =>
          window.__cspEvents.some((directive) =>
            directive.startsWith('script-src'),
          ),
        );
        assert.equal(await page.evaluate(() => window.__inlineProbe), 0);
        await frames();
      } finally {
        runtime.expectedCsp = false;
      }
      for (const path of [
        '/api/v1/unknown',
        '/health/unknown',
        '/.env',
        '/package.json',
        '/assets/missing.js',
      ]) {
        const response = await context.request.get(fixture.origin + path);
        assert.equal(response.status(), 404);
        assert.ok(
          response.headers()['content-type'].includes('application/json'),
        );
        assert.ok(!(await response.text()).includes('<!doctype'));
      }
    },
  );
  await check(
    'only display hints reach local storage and the session cookie remains inaccessible to scripts',
    async () => {
      const storage = await page.evaluate(() => ({
        keys: Object.keys(localStorage),
        cookie: document.cookie,
      }));
      assert.ok(
        storage.keys.every((key) =>
          ['arkebraid.locale', 'arkebraid.theme'].includes(key),
        ),
      );
      assert.ok(!storage.cookie.includes('arkebraid-session'));
      const cookies = await context.cookies();
      const session = cookies.find((value) =>
        value.name.includes('arkebraid-session'),
      );
      assert.ok(session?.httpOnly);
      assert.equal(session.sameSite, 'Lax');
    },
  );
  await check(
    'logout aborts old project work and delayed responses cannot restore protected content',
    async () => {
      await page.setViewportSize({ width: 1440, height: 960 });
      await navigate('#projects');
      await expect(
        page.getByTestId(`project-card-${fixture.projectId}`),
      ).toBeVisible();
      let release, observed;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const seen = new Promise((resolve) => {
        observed = resolve;
      });
      const handler = async (route) => {
        const response = await route.fetch();
        observed();
        await gate;
        await route.fulfill({ response }).catch(() => {});
      };
      const pattern = `**/api/v1/projects/${fixture.projectId}`;
      await page.route(pattern, handler);
      try {
        await page.getByTestId(`project-card-${fixture.projectId}`).click();
        await bounded(seen);
        await page.getByTestId('logout-button').first().click();
        await expect(page.getByTestId('login-submit')).toBeVisible();
        await expect(page.getByTestId('protected-shell')).toHaveCount(0);
        release();
        await frames();
        await expect(page.getByTestId('project-detail')).toHaveCount(0);
        await expect(
          page.getByText(fixture.projectName, { exact: true }),
        ).toHaveCount(0);
      } finally {
        release();
        await page.unroute(pattern, handler);
      }
    },
  );
  let coreProject;
  let coreTask;
  await check(
    'owner project creation and title-only task entry use the real versioned API',
    async () => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await signIn();
      await apiChange({ locale: 'en', theme: 'light', timezone: 'UTC' });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await navigate('#projects');
      await page.getByTestId('new-project-button').click();
      await page
        .getByTestId('project-name')
        .fill('P2.1 browser workflow – Café');
      const createdProject = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/projects' &&
          response.request().method() === 'POST' &&
          response.status() === 201,
      );
      await page.getByTestId('project-create-submit').click();
      const projectResponse = await createdProject;
      coreProject = await projectResponse.json();
      assert.equal(projectResponse.headers()['idempotency-replayed'], 'false');
      assert.equal(coreProject.status, 'active');
      await navigate(`#projects/${coreProject.id}`);
      await page.getByTestId('new-task-button').click();
      await page.getByTestId('task-create-submit').click();
      await expect(page.getByTestId('task-create-title')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      await scanCurrent('core-task-required-validation');
      await page
        .getByTestId('task-create-title')
        .fill('Title only – <em>literal</em>');
      const createdTask = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === '/api/v1/tasks' &&
          response.request().method() === 'POST' &&
          response.status() === 201,
      );
      await page.getByTestId('task-create-submit').click();
      const response = await createdTask;
      coreTask = await response.json();
      assert.equal(coreTask.number, 1);
      assert.equal(coreTask.lifecycle, 'open');
      assert.equal(coreTask.assignee_id, null);
      assert.equal(coreTask.pull_enabled, false);
      assert.equal(coreTask.description, '');
      assert.ok(response.request().headers()['idempotency-key']);
      await taskDetail(coreTask.id);
      assert.equal(await page.locator('.task-detail-title em').count(), 0);
      await scanCurrent('core-task-title-only');
    },
  );
  await check(
    'editing another agent’s assigned task preserves its assignment',
    async () => {
      await navigate(`#projects/${fixture.projectId}`);
      await taskDetail(fixture.assignedTaskId);
      await expect(page.getByTestId('task-detail-assignee')).toHaveText(
        'Browser fixture agent',
      );
      await page
        .getByTestId('task-edit-description')
        .fill('A descriptive edit only. Café.');
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/v1/tasks/${fixture.assignedTaskId}` &&
          response.request().method() === 'PATCH' &&
          response.status() === 200,
      );
      await page.getByTestId('task-save').click();
      const updated = await (await saved).json();
      assert.equal(updated.assignee_id, fixture.assignedAgentId);
      assert.equal(updated.description, 'A descriptive edit only. Café.');
      await expect(page.getByTestId('task-detail-assignee')).toHaveText(
        'Browser fixture agent',
      );
      await scanCurrent('core-foreign-assignee-preserved');
    },
  );
  await check(
    'ordinary task edits retain local intent across a real stale-version conflict',
    async () => {
      await navigate(`#projects/${coreProject.id}`);
      await expect(page.getByTestId('task-edit-form')).toBeVisible();
      await page.getByTestId('task-edit-priority').selectOption('high');
      await page.getByTestId('task-edit-assign').selectOption('me');
      await page.getByTestId('task-edit-due').fill('2028-02-29');
      let saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/tasks/${coreTask.id}` &&
          response.request().method() === 'PATCH' &&
          response.status() === 200,
      );
      await page.getByTestId('task-save').click();
      coreTask = await (await saved).json();
      assert.equal(coreTask.assignee_id, fixture.ownerId);
      assert.equal(coreTask.priority, 'high');
      assert.equal(coreTask.due_date, '2028-02-29');
      await page
        .getByTestId('task-edit-description')
        .fill('Local intent stays visible.');
      await coreApi(
        'PATCH',
        `/tasks/${coreTask.id}`,
        { description: 'Another editor saved this.', priority: 'urgent' },
        coreTask.version,
      );
      await page.getByTestId('task-save').click();
      await expect(page.getByTestId('task-conflict-keep')).toBeVisible();
      await expect(page.getByTestId('task-edit-description')).toHaveValue(
        'Local intent stays visible.',
      );
      await scanCurrent('core-task-stale-conflict');
      await page.getByTestId('task-conflict-keep').click();
      saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/tasks/${coreTask.id}` &&
          response.request().method() === 'PATCH' &&
          response.status() === 200,
      );
      await page.getByTestId('task-save').click();
      coreTask = await (await saved).json();
      assert.equal(coreTask.description, 'Local intent stays visible.');
      assert.equal(
        coreTask.priority,
        'urgent',
        'Retry preserves unrelated concurrent fields',
      );
      await screenshot('task-detail-desktop-en-light.png');
    },
  );
  await check(
    'selected task and authored drafts survive settings navigation in all four languages',
    async () => {
      const title = 'Café – authored task draft';
      await page.getByTestId('task-edit-title').fill(title);
      for (const [index, locale] of locales.entries()) {
        await page.setViewportSize({
          width: index % 2 ? 390 : 1280,
          height: 900,
        });
        await settings();
        await page.getByTestId('timezone-input').fill('Pacific/Honolulu');
        await display(locale, index % 2 ? 'dark' : 'light');
        await navigate(`#projects/${coreProject.id}`);
        await expect(page.getByTestId('task-edit-title')).toHaveValue(title);
        await expect(page.getByTestId('task-save')).toBeVisible();
        const due = new Intl.DateTimeFormat(locale, {
          dateStyle: 'long',
          timeZone: 'UTC',
        }).format(new Date('2028-02-29T00:00:00Z'));
        await expect(page.getByTestId('task-detail-due')).toHaveText(due);
        await noOverflow();
        await scanCurrent('core-task-edit-locale');
      }
      await screenshot('task-detail-phone-fr-dark.png');
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/tasks/${coreTask.id}` &&
          response.request().method() === 'PATCH' &&
          response.status() === 200,
      );
      await page.getByTestId('task-save').click();
      coreTask = await (await saved).json();
      assert.equal(coreTask.title, title);
      await backToTasks();
    },
  );
  await check(
    'a failed response after creation commit replays the same intent across remount without duplication',
    async () => {
      await page.getByTestId('new-task-button').click();
      await page
        .getByTestId('task-create-title')
        .fill('Retry the committed intent');
      const keys = [];
      let committed;
      let replayed = false;
      let replayComplete;
      const replaySeen = new Promise((resolve) => {
        replayComplete = resolve;
      });
      const pattern = '**/api/v1/tasks';
      const handler = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        if (response.status() !== 201) return route.fulfill({ response });
        keys.push(route.request().headers()['idempotency-key']);
        if (!committed) {
          committed = await response.json();
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: 'service_unavailable',
                message: 'Fixture response failure.',
                request_id: 'browser-fixture',
              },
            },
          });
        }
        replayed = response.headers()['idempotency-replayed'] === 'true';
        await route.fulfill({ response });
        replayComplete();
      };
      await page.route(pattern, handler);
      try {
        await page.getByTestId('task-create-submit').click();
        await expect(
          page.getByTestId('task-create-form').getByRole('alert'),
        ).toBeVisible();
        await scanCurrent('core-task-creation-retry');
        await settings();
        await display('de', 'dark');
        await navigate(`#projects/${coreProject.id}`);
        await expect(page.getByTestId('task-create-title')).toHaveValue(
          'Retry the committed intent',
        );
        await page.getByTestId('task-create-submit').click();
        await expect(
          page.getByTestId(`task-row-${committed.id}`),
        ).toBeVisible();
        await bounded(replaySeen);
        assert.equal(keys.length, 2);
        assert.equal(keys[0], keys[1]);
        assert.equal(replayed, true);
        const list = await coreApi(
          'GET',
          `/tasks?project_id=${coreProject.id}&limit=100`,
        );
        assert.equal(
          list.tasks.filter(
            (task) => task.title === 'Retry the committed intent',
          ).length,
          1,
        );
      } finally {
        await page.unroute(pattern, handler);
      }
    },
  );
  await check(
    'new edits typed during committed create/save responses stay visible and can be saved next',
    async () => {
      await page.getByTestId('new-task-button').click();
      await page
        .getByTestId('task-create-title')
        .fill('Submitted while waiting');
      let release, observed, created;
      let held = false;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const seen = new Promise((resolve) => {
        observed = resolve;
      });
      const pattern = '**/api/v1/tasks';
      const handler = async (route) => {
        if (route.request().method() !== 'POST' || held)
          return route.continue();
        const response = await route.fetch();
        if (response.status() !== 201) return route.fulfill({ response });
        held = true;
        created = await response.json();
        observed();
        await gate;
        await route.fulfill({ response });
      };
      await page.route(pattern, handler);
      try {
        await page.getByTestId('task-create-submit').click();
        await bounded(seen);
        await page.getByTestId('task-create-title').fill('Next draft remains');
        release();
        await expect(page.getByTestId('task-create-submit')).toBeEnabled();
        await expect(page.getByTestId('task-create-title')).toHaveValue(
          'Next draft remains',
        );
      } finally {
        release();
        await page.unroute(pattern, handler);
      }
      await page.getByTestId('task-create-cancel').click();
      await taskDetail(created.id);
      await page
        .getByTestId('task-edit-description')
        .fill('First save snapshot');
      let releaseSave, observedSave;
      let savedHeld = false;
      const saveGate = new Promise((resolve) => {
        releaseSave = resolve;
      });
      const saveSeen = new Promise((resolve) => {
        observedSave = resolve;
      });
      const savePattern = `**/api/v1/tasks/${created.id}`;
      const saveHandler = async (route) => {
        if (route.request().method() !== 'PATCH' || savedHeld)
          return route.continue();
        const response = await route.fetch();
        if (response.status() !== 200) return route.fulfill({ response });
        savedHeld = true;
        observedSave();
        await saveGate;
        await route.fulfill({ response });
      };
      await page.route(savePattern, saveHandler);
      try {
        await page.getByTestId('task-save').click();
        await bounded(saveSeen);
        await page
          .getByTestId('task-edit-description')
          .fill('Newer edit after submission');
        releaseSave();
        await expect(page.getByTestId('task-save')).toBeEnabled();
        await expect(page.getByTestId('task-edit-description')).toHaveValue(
          'Newer edit after submission',
        );
      } finally {
        releaseSave();
        await page.unroute(savePattern, saveHandler);
      }
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/tasks/${created.id}` &&
          response.request().method() === 'PATCH' &&
          response.status() === 200,
      );
      await page.getByTestId('task-save').click();
      assert.equal(
        (await (await saved).json()).description,
        'Newer edit after submission',
      );
      await scanCurrent('core-task-newer-edits');
      await backToTasks();
    },
  );
  await check(
    'recoverable task trash and restore send current versions and preserve the visible identifier',
    async () => {
      await taskDetail(coreTask.id);
      coreTask = await coreApi(
        'PATCH',
        `/tasks/${coreTask.id}`,
        { description: 'Concurrent edit before trash.' },
        coreTask.version,
      );
      const rejectedTrash = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/tasks/${coreTask.id}` &&
          response.request().method() === 'DELETE' &&
          response.status() === 409,
      );
      await page.getByTestId('task-trash').click();
      const firstTrashKey = (await rejectedTrash).request().headers()[
        'idempotency-key'
      ];
      await expect(page.getByTestId('task-conflict-latest')).toBeEnabled();
      await page.getByTestId('task-conflict-latest').click();
      const removed = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/v1/tasks/${coreTask.id}` &&
          response.request().method() === 'DELETE' &&
          response.status() === 200,
      );
      await page.getByTestId('task-trash').click();
      const trashResponse = await removed;
      assert.notEqual(
        trashResponse.request().headers()['idempotency-key'],
        firstTrashKey,
        'A rejected stale action gets a fresh intent after explicit reload',
      );
      assert.equal(
        trashResponse.request().headers()['if-match'],
        `"${coreTask.version}"`,
      );
      const trashed = await trashResponse.json();
      await expect(page.getByTestId(`task-row-${coreTask.id}`)).toHaveCount(0);
      await page.getByTestId('task-trash-filter').selectOption('true');
      await page.getByTestId(`task-row-${coreTask.id}`).click();
      await expect(page.getByTestId('task-restore')).toBeVisible();
      await expect(page.getByTestId('task-save')).toHaveCount(0);
      await scanCurrent('core-task-trash-detail');
      const otherRestore = await coreApi(
        'POST',
        `/tasks/${coreTask.id}/restore`,
        {},
        trashed.version,
      );
      const newestTrash = await coreApi(
        'DELETE',
        `/tasks/${coreTask.id}`,
        {},
        otherRestore.version,
      );
      const rejectedRestore = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/v1/tasks/${coreTask.id}/restore` &&
          response.request().method() === 'POST' &&
          response.status() === 409,
      );
      await page.getByTestId('task-restore').click();
      const firstRestoreKey = (await rejectedRestore).request().headers()[
        'idempotency-key'
      ];
      await expect(page.getByTestId('task-conflict-latest')).toBeEnabled();
      await page.getByTestId('task-conflict-latest').click();
      const restored = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/v1/tasks/${coreTask.id}/restore` &&
          response.request().method() === 'POST' &&
          response.status() === 200,
      );
      await page.getByTestId('task-restore').click();
      const restoreResponse = await restored;
      assert.notEqual(
        restoreResponse.request().headers()['idempotency-key'],
        firstRestoreKey,
      );
      assert.equal(
        restoreResponse.request().headers()['if-match'],
        `"${newestTrash.version}"`,
      );
      const value = await restoreResponse.json();
      assert.equal(value.number, coreTask.number);
      assert.equal(value.id, coreTask.id);
      assert.equal(value.trashed_at, null);
      await expect(page.getByTestId('task-edit-form')).toBeVisible();
      await backToTasks();
      await page.getByTestId('task-trash-filter').selectOption('false');
      await expect(page.getByTestId(`task-row-${coreTask.id}`)).toBeVisible();
    },
  );
  await check(
    'task filters and continuation load the real shared records without resetting locale',
    async () => {
      for (let index = 0; index < 26; index++)
        await coreApi('POST', '/tasks', {
          project_id: coreProject.id,
          title: `Page task ${index + 1}`,
        });
      await page.reload({ waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('protected-shell')).toBeVisible();
      const rows = page.locator('[data-testid^="task-row-"]');
      await expect(rows).toHaveCount(25);
      await page.getByTestId('task-load-more').click();
      const all = await coreApi(
        'GET',
        `/tasks?project_id=${coreProject.id}&limit=100`,
      );
      await expect(rows).toHaveCount(all.returned);
      await page.getByTestId('task-assignee-filter').selectOption('mine');
      await expect(rows).toHaveCount(1);
      await expect(page.getByTestId(`task-row-${coreTask.id}`)).toBeVisible();
      await page.getByTestId('task-assignee-filter').selectOption('unassigned');
      await expect(page.getByTestId(`task-row-${coreTask.id}`)).toHaveCount(0);
      await page.getByTestId('task-lifecycle-filter').selectOption('done');
      await expect(rows).toHaveCount(0);
      await page.getByTestId('task-assignee-filter').selectOption('');
      await page.getByTestId('task-lifecycle-filter').selectOption('');
      await expect(rows).toHaveCount(25);
      await display('en', 'light');
      await page.setViewportSize({ width: 1280, height: 900 });
      await noOverflow();
      await scanCurrent('core-task-filtered-list');
      await screenshot('task-list-desktop-en-light.png');
    },
  );
  await check(
    'archived task detail remains readable and offers no write or restore control',
    async () => {
      await navigate(`#projects/${fixture.archivedProjectId}`);
      await expect(page.getByTestId('tasks-archived-notice')).toBeVisible();
      await expect(page.getByTestId('new-task-button')).toHaveCount(0);
      await page.getByTestId('task-trash-filter').selectOption('true');
      await page.getByTestId(`task-row-${fixture.archivedTaskId}`).click();
      await expect(
        page.getByText('Archived task description.', { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText('Archived acceptance text.', { exact: true }),
      ).toBeVisible();
      for (const id of ['task-save', 'task-trash', 'task-restore'])
        await expect(page.getByTestId(id)).toHaveCount(0);
      await scanCurrent('core-archived-task-readonly');
    },
  );
  await check(
    'ordinary Start, Release, Resume and Done preserve responsibility and save one durable result',
    async () => {
      const item = await executionTask('P2.2 ordinary execution – Café');
      await openExecutionTask(item.id);
      const result = '  Saved result – e\u0301 💡\n<em>literal</em>  ';
      await page.getByTestId('task-result').fill(result);
      const started = await executionClick(item.id, 'claim', 'task-start');
      assert.equal(started.value.lifecycle, 'in_progress');
      assert.equal(started.value.assignee_id, fixture.ownerId);
      assert.equal(started.value.version, item.version + 1);
      assert.deepEqual(started.intent.body, {});
      const firstGeneration = started.value.active_claim.generation;
      await expect(page.getByTestId('task-result')).toHaveValue(result);
      await expect(page.getByTestId('task-edit-assign')).toBeDisabled();
      await expect(page.getByTestId('task-edit-pull')).toBeDisabled();
      await executionMatrix('execution-active-claim', 'execution-active');
      const released = await executionClick(item.id, 'release', 'task-release');
      assert.deepEqual(released.intent.body, { generation: firstGeneration });
      assert.equal(released.value.active_claim, null);
      assert.equal(released.value.assignee_id, fixture.ownerId);
      assert.equal(released.value.lifecycle, 'in_progress');
      await expect(page.getByTestId('task-result')).toHaveValue(result);
      const resumed = await executionClick(item.id, 'claim', 'task-start');
      assert.notEqual(resumed.value.active_claim.generation, firstGeneration);
      const completed = await executionClick(item.id, 'complete', 'task-done');
      assert.deepEqual(completed.intent.body, {
        mode: 'claimed',
        generation: resumed.value.active_claim.generation,
        result,
      });
      assert.equal(completed.value.version, item.version + 4);
      assert.equal(completed.value.lifecycle, 'done');
      assert.equal(completed.value.active_claim, null);
      assert.equal(completed.value.completion.result, result);
      await expect(page.getByTestId('task-completion-result')).toHaveText(
        result,
      );
      assert.equal(
        await page.getByTestId('task-completion-result').locator('em').count(),
        0,
      );
      for (const id of [
        'task-start',
        'task-release',
        'task-done',
        'recovery-submit',
        'task-result-draft',
        'task-recovery-reason-draft',
      ])
        await expect(page.getByTestId(id)).toHaveCount(0);
      await executionMatrix(
        'execution-completed-result',
        'execution-completed',
      );
      const saved = executionSnapshot(item.id);
      assert.deepEqual(
        saved.claims.map((claim) => claim.state),
        ['released', 'completed'],
      );
      assert.equal(saved.completions.length, 1);
      assert.equal(saved.completions[0].result, result);
      assert.equal(
        saved.completions[0].generation,
        resumed.value.active_claim.generation,
      );
      assert.deepEqual(
        saved.audit.map((entry) => entry.event),
        [
          'task_created',
          'task_claimed',
          'task_released',
          'task_claimed',
          'task_completed',
        ],
      );
    },
  );
  await check(
    'an OPEN unassigned task supports human quick Done without a preceding Start',
    async () => {
      const item = await executionTask('P2.2 quick completion');
      await page.setViewportSize({ width: 1280, height: 900 });
      await openExecutionTask(item.id);
      await display('es', 'dark');
      await page.setViewportSize({ width: 390, height: 844 });
      const result = '  Hecho sin iniciar antes. 💡  ';
      await expect(page.getByTestId('task-start')).toBeVisible();
      await expect(page.getByTestId('task-done')).toBeVisible();
      await page.getByTestId('task-result').fill(result);
      const completed = await executionClick(item.id, 'complete', 'task-done');
      assert.deepEqual(completed.intent.body, { mode: 'quick', result });
      assert.equal(completed.value.version, item.version + 1);
      assert.equal(completed.value.lifecycle, 'done');
      assert.equal(completed.value.assignee_id, fixture.ownerId);
      assert.equal(completed.value.active_claim, null);
      await expect(page.getByTestId('task-completion-result')).toHaveText(
        result,
      );
      const saved = executionSnapshot(item.id);
      assert.equal(saved.claims.length, 1);
      assert.equal(saved.claims[0].state, 'completed');
      assert.equal(saved.completions.length, 1);
      assert.equal(saved.completions[0].result, result);
      assert.equal(
        saved.audit.filter((entry) => entry.event === 'task_completed').length,
        1,
      );
      assert.equal(
        saved.audit.filter((entry) => entry.event === 'task_claimed').length,
        0,
      );
      await noOverflow();
      await scanCurrent('execution-open-quick-complete');
      await screenshot('execution-quick-completed-phone-es-dark.png');
    },
  );
  await check(
    'P3.1 grouping Done waits for the child and saves the result without a claim',
    async () => {
      const parent = await executionTask('Grouping browser task');
      const child = await executionTask('Grouping browser child', {
        parent_id: parent.id,
        parent_version: parent.version,
      });
      await openExecutionTask(parent.id);
      await expect(page.getByTestId('task-start')).toHaveCount(0);
      await expect(page.getByTestId('task-done')).toHaveCount(0);
      await coreApi('POST', `/tasks/${child.id}/cancel`, {}, child.version);
      await openExecutionTask(parent.id);
      await expect(page.getByTestId('task-start')).toHaveCount(0);
      const result = 'Children closed. Grouping result saved.';
      await page.getByTestId('task-result').fill(result);
      const completed = await executionClick(
        parent.id,
        'complete',
        'task-done',
      );
      assert.deepEqual(completed.intent.body, { mode: 'grouping', result });
      assert.equal(completed.value.lifecycle, 'done');
      assert.equal(completed.value.assignee_id, null);
      assert.equal(completed.value.completion.generation, null);
      await expect(page.getByTestId('task-completion-result')).toHaveText(
        result,
      );
      const saved = executionSnapshot(parent.id);
      assert.equal(saved.claims.length, 0);
      assert.equal(saved.completions.length, 1);
      assert.equal(saved.completions[0].result, result);
      await scanCurrent('execution-grouping-complete');
    },
  );
  await check(
    'P3.2 independent readiness reasons gate the ordinary Start and Done actions',
    async () => {
      const prerequisite = await executionTask('Browser prerequisite');
      const dependent = await executionTask('Browser dependent');
      const linked = await coreApi(
        'POST',
        `/tasks/${dependent.id}/dependencies`,
        {
          prerequisite_task_id: prerequisite.id,
          prerequisite_version: prerequisite.version,
        },
        dependent.version,
      );
      const reason = 'Awaiting written approval <literal>';
      const blocked = await coreApi(
        'PUT',
        `/tasks/${dependent.id}/blocker`,
        {
          reason,
        },
        linked.version,
      );
      await openExecutionTask(dependent.id);
      await expect(page.getByTestId('task-manual-blocked')).toContainText(
        reason,
      );
      await expect(page.getByTestId('task-prerequisite-blocked')).toBeVisible();
      await expect(page.getByTestId('task-start')).toHaveCount(0);
      await expect(page.getByTestId('task-done')).toHaveCount(0);
      await scanCurrent('execution-independent-blockers');
      await coreApi(
        'DELETE',
        `/tasks/${dependent.id}/blocker`,
        {},
        blocked.version,
      );
      await openExecutionTask(dependent.id);
      await expect(page.getByTestId('task-manual-blocked')).toHaveCount(0);
      await expect(page.getByTestId('task-prerequisite-blocked')).toBeVisible();
      await expect(page.getByTestId('task-start')).toHaveCount(0);
      const current = await coreApi('GET', `/tasks/${prerequisite.id}`);
      await coreApi(
        'POST',
        `/tasks/${prerequisite.id}/complete`,
        { mode: 'quick' },
        current.version,
      );
      await openExecutionTask(dependent.id);
      await expect(page.getByTestId('task-prerequisite-blocked')).toHaveCount(
        0,
      );
      await expect(page.getByTestId('task-start')).toBeVisible();
      await expect(page.getByTestId('task-done')).toBeVisible();
    },
  );
  await check(
    'foreign active work requires a reason-bearing explicit recovery tied to its displayed generation',
    async () => {
      await openExecutionTask(fixture.foreignClaimTaskId);
      await page.setViewportSize({ width: 1280, height: 900 });
      await display('en', 'light');
      for (const id of ['task-start', 'task-done', 'task-release'])
        await expect(page.getByTestId(id)).toHaveCount(0);
      await expect(page.getByTestId('task-claim-holder')).toContainText(
        'Browser fixture agent',
      );
      await expect(page.getByTestId('recovery-action')).toHaveValue('start');
      await expect(page.getByTestId('recovery-generation')).toHaveCount(0);
      let attempts = 0;
      const seen = (request) => {
        if (
          new URL(request.url()).pathname ===
            commandPath(fixture.foreignClaimTaskId, 'recover') &&
          request.method() === 'POST'
        )
          attempts += 1;
      };
      page.on('request', seen);
      try {
        await page.getByTestId('recovery-reason').fill(' \n\t ');
        await page.getByTestId('recovery-submit').click();
        await expect(page.getByTestId('recovery-validation')).toBeVisible();
        await expect(page.getByTestId('recovery-reason')).toHaveAttribute(
          'aria-invalid',
          'true',
        );
        assert.equal(attempts, 0);
        await scanCurrent('execution-owner-reason-validation');
        const reason = '  Deliberate owner recovery. Übernahme 💡  ';
        await page.getByTestId('recovery-reason').fill(reason);
        await screenshot('execution-recovery-desktop-en-light.png');
        const recovered = await executionClick(
          fixture.foreignClaimTaskId,
          'recover',
          'recovery-submit',
        );
        assert.deepEqual(recovered.intent.body, {
          action: 'start',
          generation: fixture.foreignClaimGeneration,
          reason,
        });
        assert.equal(attempts, 1);
        assert.equal(recovered.value.assignee_id, fixture.ownerId);
        assert.notEqual(
          recovered.value.active_claim.generation,
          fixture.foreignClaimGeneration,
        );
        await expect(page.getByTestId('task-release')).toBeEnabled();
        await expect(page.getByTestId('recovery-submit')).toHaveCount(0);
        const saved = executionSnapshot(fixture.foreignClaimTaskId);
        assert.equal(saved.claims.length, 2);
        assert.equal(saved.claims[0].state, 'invalidated');
        assert.equal(saved.claims[0].recovery_reason, reason);
        assert.equal(saved.claims[0].recovered_by_id, fixture.ownerId);
        assert.equal(saved.claims[1].state, 'active');
        assert.equal(saved.claims[1].principal_id, fixture.ownerId);
        assert.equal(
          saved.audit.at(-1).metadata.invalidated_generation,
          fixture.foreignClaimGeneration,
        );
      } finally {
        page.off('request', seen);
      }
    },
  );
  await check(
    'foreign unclaimed recovery keeps action, reason and result through Settings in every locale and theme',
    async () => {
      await openExecutionTask(fixture.foreignUnclaimedTaskId);
      for (const id of ['task-start', 'task-done', 'task-release'])
        await expect(page.getByTestId(id)).toHaveCount(0);
      const reason = '  Explicit recovery of assigned work. Café e\u0301  ';
      const result = '  Résultat authored once. <em>literal</em> 💡\n  ';
      await page.getByTestId('recovery-action').selectOption('complete');
      await page.getByTestId('recovery-reason').fill(reason);
      await page.getByTestId('recovery-result').fill(result);
      for (const [index, locale] of locales.entries())
        for (const theme of ['light', 'dark']) {
          await settings();
          await display(locale, theme);
          await page.setViewportSize({
            width: index % 2 ? 390 : 1280,
            height: 900,
          });
          await navigate(`#projects/${fixture.executionProjectId}`);
          await expect(page.getByTestId('recovery-action')).toHaveValue(
            'complete',
          );
          await expect(page.getByTestId('recovery-reason')).toHaveValue(reason);
          await expect(page.getByTestId('recovery-result')).toHaveValue(result);
          await expect(page.getByTestId('task-start')).toHaveCount(0);
          await expect(page.getByTestId('task-done')).toHaveCount(0);
          await noOverflow();
          await scanCurrent('execution-recovery-locale-drafts');
          if (
            (locale === 'en' && theme === 'light') ||
            (locale === 'fr' && theme === 'dark')
          )
            await screenshot(
              `execution-recovery-drafts-${locale === 'en' ? 'desktop' : 'phone'}-${locale}-${theme}.png`,
            );
        }
      const recovered = await executionClick(
        fixture.foreignUnclaimedTaskId,
        'recover',
        'recovery-submit',
      );
      assert.deepEqual(recovered.intent.body, {
        action: 'complete',
        generation: null,
        reason,
        result,
      });
      assert.equal(recovered.value.assignee_id, fixture.ownerId);
      assert.equal(recovered.value.lifecycle, 'done');
      assert.equal(recovered.value.active_claim, null);
      await expect(page.getByTestId('task-completion-result')).toHaveText(
        result,
      );
      const saved = executionSnapshot(fixture.foreignUnclaimedTaskId);
      assert.equal(saved.claims.length, 1);
      assert.equal(saved.claims[0].state, 'completed');
      assert.equal(saved.claims[0].recovery_reason, reason);
      assert.equal(saved.completions.length, 1);
      assert.equal(saved.completions[0].result, result);
      assert.equal(saved.audit.at(-1).metadata.invalidated_generation, null);
    },
  );
  await check(
    'an uncertain committed Start retries its exact intent after remount and resyncs a newer generation',
    async () => {
      const item = await executionTask('P2.2 retry a historical claim');
      await openExecutionTask(item.id);
      const pattern = `**${commandPath(item.id, 'claim')}`;
      const intents = [];
      let committed;
      let replayed = false;
      const handler = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        intents.push(requestIntent(route.request()));
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        if (!committed) {
          committed = await response.json();
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: 'service_unavailable',
                message: 'Fixture response lost after commit.',
                request_id: 'browser-fixture',
              },
            },
          });
        }
        replayed = response.headers()['idempotency-replayed'] === 'true';
        await route.fulfill({ response });
      };
      await page.route(pattern, handler);
      try {
        await page.getByTestId('task-start').click();
        await expect(
          page.getByTestId('task-execution').getByRole('alert'),
        ).toBeVisible();
        await expect(page.getByTestId('task-execution-pending')).toBeVisible();
        await expect(page.getByTestId('task-start')).toBeDisabled();
        await expect(page.getByTestId('task-done')).toBeDisabled();
        const released = await coreApi(
          'POST',
          `/tasks/${item.id}/release`,
          { generation: committed.active_claim.generation },
          committed.version,
        );
        const resumed = await coreApi(
          'POST',
          `/tasks/${item.id}/claim`,
          {},
          released.version,
        );
        const beforeRetry = executionSnapshot(item.id);
        await settings();
        await display('de', 'dark');
        await navigate(`#projects/${fixture.executionProjectId}`);
        await expect(
          page.getByTestId('task-execution').getByRole('alert'),
        ).toHaveCount(0);
        await expect(page.getByTestId('task-execution-pending')).toBeVisible();
        await expect(page.getByTestId('task-execution-retry')).toBeEnabled();
        await expect(page.getByTestId('task-release')).toBeDisabled();
        await expect(page.getByTestId('task-done')).toBeDisabled();
        await page.setViewportSize({ width: 390, height: 844 });
        await noOverflow();
        await scanCurrent('execution-uncertain-retry-remount');
        await screenshot('execution-pending-phone-de-dark.png');
        const retried = await executionClick(
          item.id,
          'claim',
          'task-execution-retry',
        );
        assert.equal(replayed, true);
        assert.equal(retried.value.version, committed.version);
        assert.equal(
          retried.value.active_claim.generation,
          committed.active_claim.generation,
        );
        assert.equal(intents.length, 2);
        assert.deepEqual(intents[1], intents[0]);
        assert.deepEqual(executionSnapshot(item.id), beforeRetry);
        await expect(page.getByTestId('task-execution-pending')).toHaveCount(0);
        const current = await freshExecution(item.id);
        assert.equal(
          current.active_claim.generation,
          resumed.active_claim.generation,
        );
        const next = await executionClick(item.id, 'release', 'task-release');
        assert.deepEqual(next.intent.body, {
          generation: resumed.active_claim.generation,
        });
        assert.equal(next.intent.version, `"${resumed.version}"`);
      } finally {
        await page.unroute(pattern, handler);
      }
    },
  );
  await check(
    'an uncertain committed completion retries unchanged after Settings without duplicating its result or audit',
    async () => {
      const item = await executionTask('P2.2 completion retry', {
        assignee_id: fixture.ownerId,
      });
      await openExecutionTask(item.id);
      const started = await executionClick(item.id, 'claim', 'task-start');
      const result =
        '  One durable completion – Café 💡\nSaved exactly once.  ';
      await page.getByTestId('task-result').fill(result);
      const pattern = `**${commandPath(item.id, 'complete')}`;
      const intents = [];
      let committed;
      const handler = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        intents.push(requestIntent(route.request()));
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        if (!committed) {
          committed = await response.json();
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: 'service_unavailable',
                message: 'Fixture response lost after completion.',
                request_id: 'browser-fixture',
              },
            },
          });
        }
        assert.equal(response.headers()['idempotency-replayed'], 'true');
        await route.fulfill({ response });
      };
      await page.route(pattern, handler);
      try {
        await page.getByTestId('task-done').click();
        await expect(
          page.getByTestId('task-execution').getByRole('alert'),
        ).toBeVisible();
        const beforeRetry = executionSnapshot(item.id);
        assert.equal(beforeRetry.completions.length, 1);
        assert.equal(beforeRetry.completions[0].result, result);
        await settings();
        await display('fr', 'dark');
        await navigate(`#projects/${fixture.executionProjectId}`);
        await expect(page.getByTestId('task-completion-result')).toHaveText(
          result,
        );
        await expect(page.getByTestId('task-execution-pending')).toBeVisible();
        await expect(page.getByTestId('task-execution-retry')).toBeEnabled();
        const retried = await executionClick(
          item.id,
          'complete',
          'task-execution-retry',
        );
        assert.equal(retried.value.completion.id, committed.completion.id);
        assert.equal(intents.length, 2);
        assert.deepEqual(intents[1], intents[0]);
        assert.deepEqual(intents[0].body, {
          mode: 'claimed',
          generation: started.value.active_claim.generation,
          result,
        });
        assert.equal(intents[0].version, `"${started.value.version}"`);
        assert.deepEqual(executionSnapshot(item.id), beforeRetry);
        await expect(page.getByTestId('task-execution-pending')).toHaveCount(0);
        await expect(page.getByTestId('task-completion-result')).toHaveText(
          result,
        );
        await scanCurrent('execution-completed-historical-retry');
      } finally {
        await page.unroute(pattern, handler);
      }
    },
  );
  await check(
    'new recovery action, reason and result edits survive a held committed response and remain a new explicit intent',
    async () => {
      await openExecutionTask(fixture.heldRecoveryTaskId);
      await page.getByTestId('recovery-action').selectOption('release');
      const firstReason = '  Release the saved foreign execution.  ';
      const nextReason =
        '  A newer deliberate completion reason. Übernahme 💡  ';
      const nextResult =
        '  Newer authored result e\u0301\nMust survive the earlier response.  ';
      const retainedReason =
        '  New local reason typed after completion committed. 💡  ';
      const retainedResult =
        '  New local result typed after completion committed. e\u0301 💡  ';
      await page.getByTestId('recovery-reason').fill(firstReason);
      const pattern = `**${commandPath(fixture.heldRecoveryTaskId, 'recover')}`;
      let release, observed, releaseComplete, observedComplete;
      const commands = [];
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const seen = new Promise((resolve) => {
        observed = resolve;
      });
      const completeGate = new Promise((resolve) => {
        releaseComplete = resolve;
      });
      const completeSeen = new Promise((resolve) => {
        observedComplete = resolve;
      });
      const handler = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        commands.push(requestIntent(route.request()));
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        if (commands.length === 1) {
          observed();
          await gate;
        } else {
          observedComplete();
          await completeGate;
        }
        await route.fulfill({ response });
      };
      await page.route(pattern, handler);
      try {
        await page.getByTestId('recovery-submit').click();
        await bounded(seen);
        await page.getByTestId('recovery-action').selectOption('complete');
        await page.getByTestId('recovery-reason').fill(nextReason);
        await page.getByTestId('recovery-result').fill(nextResult);
        const current = detailResponse(fixture.heldRecoveryTaskId);
        release();
        await current;
        await expect(page.getByTestId('recovery-action')).toHaveValue(
          'complete',
        );
        await expect(page.getByTestId('recovery-reason')).toHaveValue(
          nextReason,
        );
        await expect(page.getByTestId('recovery-result')).toHaveValue(
          nextResult,
        );
        await expect(page.getByTestId('recovery-submit')).toBeEnabled();
        const released = executionSnapshot(fixture.heldRecoveryTaskId);
        assert.equal(released.claims[0].state, 'invalidated');
        assert.equal(released.claims[0].recovery_reason, firstReason);
        assert.equal(released.completions.length, 0);
        await scanCurrent('execution-newer-recovery-drafts');
        const completed = commandResponse(
          fixture.heldRecoveryTaskId,
          'recover',
        );
        await page.getByTestId('recovery-submit').click();
        await bounded(completeSeen);
        await page.getByTestId('recovery-reason').fill(retainedReason);
        await page.getByTestId('recovery-result').fill(retainedResult);
        const afterComplete = detailResponse(fixture.heldRecoveryTaskId);
        releaseComplete();
        assert.equal((await completed).status(), 200);
        await afterComplete;
        assert.deepEqual(commands[1].body, {
          action: 'complete',
          generation: null,
          reason: nextReason,
          result: nextResult,
        });
        await expect(page.getByTestId('task-completion-result')).toHaveText(
          nextResult,
        );
        await expect(page.getByTestId('task-result-draft')).toHaveValue(
          retainedResult,
        );
        await expect(
          page.getByTestId('task-recovery-reason-draft'),
        ).toHaveValue(retainedReason);
        await settings();
        await display('de', 'light');
        await navigate(`#projects/${fixture.executionProjectId}`);
        await expect(page.getByTestId('task-result-draft')).toHaveValue(
          retainedResult,
        );
        await expect(
          page.getByTestId('task-recovery-reason-draft'),
        ).toHaveValue(retainedReason);
        await expect(page.getByTestId('task-completion-result')).toHaveText(
          nextResult,
        );
        await executionMatrix(
          'execution-retained-terminal-notes',
          'execution-retained-notes',
        );
        assert.equal(
          commands.length,
          2,
          'Retained local notes must not submit another command',
        );
        const saved = executionSnapshot(fixture.heldRecoveryTaskId);
        assert.equal(saved.completions.length, 1);
        assert.equal(saved.completions[0].result, nextResult);
        assert.deepEqual(
          saved.audit.map((entry) => entry.metadata.reason),
          [firstReason, nextReason],
        );
      } finally {
        release();
        releaseComplete();
        await page.unroute(pattern, handler);
      }
    },
  );
  await check(
    'stale execution versions and generations retire rejected intents and require a new action against current state',
    async () => {
      const item = await executionTask('P2.2 stale execution', {
        assignee_id: fixture.ownerId,
      });
      await openExecutionTask(item.id);
      const edited = await coreApi(
        'PATCH',
        `/tasks/${item.id}`,
        { description: 'A concurrent planning edit.' },
        item.version,
      );
      const stale = await executionClick(item.id, 'claim', 'task-start', 409);
      assert.equal(stale.value.error.code, 'conflict_stale_version');
      await expect(page.getByTestId('task-execution-pending')).toHaveCount(0);
      await expect(page.getByTestId('task-execution-retry')).toHaveCount(0);
      await expect(page.getByTestId('task-start')).toBeEnabled();
      const started = await executionClick(item.id, 'claim', 'task-start');
      assert.notEqual(started.intent.key, stale.intent.key);
      assert.equal(started.intent.version, `"${edited.version}"`);
      const released = await coreApi(
        'POST',
        `/tasks/${item.id}/release`,
        { generation: started.value.active_claim.generation },
        started.value.version,
      );
      const resumed = await coreApi(
        'POST',
        `/tasks/${item.id}/claim`,
        {},
        released.version,
      );
      const rejected = await executionClick(
        item.id,
        'release',
        'task-release',
        409,
      );
      assert.equal(rejected.value.error.code, 'claim_invalid_generation');
      await expect(page.getByTestId('task-execution-pending')).toHaveCount(0);
      await expect(page.getByTestId('task-execution-retry')).toHaveCount(0);
      await expect(page.getByTestId('task-release')).toBeEnabled();
      await scanCurrent('execution-definitive-generation-conflict');
      const current = await executionClick(item.id, 'release', 'task-release');
      assert.notEqual(current.intent.key, rejected.intent.key);
      assert.equal(current.intent.version, `"${resumed.version}"`);
      assert.deepEqual(current.intent.body, {
        generation: resumed.active_claim.generation,
      });
      const saved = executionSnapshot(item.id);
      assert.equal(saved.claims.length, 2);
      assert.ok(saved.claims.every((claim) => claim.state === 'released'));
      assert.equal(saved.completions.length, 0);
    },
  );
  await check(
    'paused work allows own or explicit owner release while archived tasks expose no execution controls',
    async () => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await openExecutionTask(fixture.pausedOwnTaskId, fixture.pausedProjectId);
      await display('fr', 'dark');
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.getByTestId('task-start')).toHaveCount(0);
      await expect(page.getByTestId('task-done')).toHaveCount(0);
      await scanCurrent('execution-paused-own-release');
      await screenshot('execution-paused-release-phone-fr-dark.png');
      const released = await executionClick(
        fixture.pausedOwnTaskId,
        'release',
        'task-release',
      );
      assert.deepEqual(released.intent.body, {
        generation: fixture.pausedOwnGeneration,
      });
      assert.equal(released.value.lifecycle, 'in_progress');
      assert.equal(released.value.assignee_id, fixture.ownerId);
      assert.equal(released.value.active_claim, null);
      for (const id of ['task-start', 'task-done', 'task-release'])
        await expect(page.getByTestId(id)).toHaveCount(0);
      await openExecutionTask(
        fixture.pausedForeignTaskId,
        fixture.pausedProjectId,
      );
      await expect(page.getByTestId('recovery-action')).toHaveValue('release');
      assert.deepEqual(
        await page
          .getByTestId('recovery-action')
          .locator('option')
          .evaluateAll((options) => options.map((option) => option.value)),
        ['release'],
      );
      await page
        .getByTestId('recovery-reason')
        .fill('Release paused foreign work deliberately.');
      const recovered = await executionClick(
        fixture.pausedForeignTaskId,
        'recover',
        'recovery-submit',
      );
      assert.equal(
        recovered.intent.body.generation,
        fixture.pausedForeignGeneration,
      );
      assert.equal(recovered.intent.body.action, 'release');
      assert.equal(recovered.value.assignee_id, fixture.assignedAgentId);
      assert.equal(recovered.value.active_claim, null);
      for (const id of [
        'task-start',
        'task-done',
        'task-release',
        'recovery-submit',
      ])
        await expect(page.getByTestId(id)).toHaveCount(0);
      assert.equal(
        executionSnapshot(fixture.pausedForeignTaskId).claims[0].state,
        'invalidated',
      );
      await openExecutionTask(
        fixture.archivedExecutionTaskId,
        fixture.archivedProjectId,
      );
      for (const id of [
        'task-execution',
        'task-start',
        'task-done',
        'task-release',
        'recovery-submit',
        'task-save',
        'task-trash',
        'task-restore',
      ])
        await expect(page.getByTestId(id)).toHaveCount(0);
      await scanCurrent('execution-archived-readonly');
    },
  );
  await check(
    'logout clears private task drafts and selection before the next authenticated session',
    async () => {
      await page.setViewportSize({ width: 1280, height: 900 });
      const privateReason = 'Private recovery reason must disappear';
      const privateResult = 'Private execution result must disappear';
      await openExecutionTask(fixture.logoutRecoveryTaskId);
      await page.getByTestId('recovery-action').selectOption('complete');
      await page.getByTestId('recovery-reason').fill(privateReason);
      await page.getByTestId('recovery-result').fill(privateResult);
      const pending = await executionTask('P2.2 logout pending intent');
      await openExecutionTask(pending.id);
      await page.getByTestId('task-result').fill(privateResult);
      const pattern = `**${commandPath(pending.id, 'claim')}`;
      const handler = async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.fulfill({
          status: 503,
          json: {
            error: {
              code: 'service_unavailable',
              message: 'Fixture private pending execution.',
              request_id: 'browser-fixture',
            },
          },
        });
      };
      await page.route(pattern, handler);
      try {
        await page.getByTestId('task-start').click();
        await expect(
          page.getByTestId('task-execution').getByRole('alert'),
        ).toBeVisible();
        await expect(page.getByTestId('task-execution-pending')).toBeVisible();
      } finally {
        await page.unroute(pattern, handler);
      }
      await navigate(`#projects/${coreProject.id}`);
      await page.getByTestId('new-task-button').click();
      await page
        .getByTestId('task-create-title')
        .fill('Private draft must disappear');
      await page.getByTestId('logout-button').click();
      await expect(page.getByTestId('login-submit')).toBeVisible();
      await signIn();
      await navigate(`#projects/${coreProject.id}`);
      await expect(page.getByTestId('task-create-title')).toHaveCount(0);
      await page.getByTestId('new-task-button').click();
      await expect(page.getByTestId('task-create-title')).toHaveValue('');
      const storage = await page.evaluate(() =>
        JSON.stringify({ ...window.localStorage }),
      );
      assert.ok(!storage.includes('Private draft must disappear'));
      assert.ok(!storage.includes(privateReason));
      assert.ok(!storage.includes(privateResult));
      await navigate(`#projects/${fixture.executionProjectId}`);
      await expect(page.getByTestId('task-lifecycle-filter')).toBeVisible();
      await expect(page.locator('.task-detail')).toHaveCount(0);
      await openExecutionTask(fixture.logoutRecoveryTaskId);
      await expect(page.getByTestId('recovery-action')).toHaveValue('start');
      await expect(page.getByTestId('recovery-reason')).toHaveValue('');
      await page.getByTestId('recovery-action').selectOption('complete');
      await expect(page.getByTestId('recovery-result')).toHaveValue('');
      await openExecutionTask(pending.id);
      await expect(page.getByTestId('task-result')).toHaveValue('');
      await expect(page.getByTestId('task-execution-pending')).toHaveCount(0);
      await expect(page.getByTestId('task-execution-retry')).toHaveCount(0);
      await openExecutionTask(fixture.heldRecoveryTaskId);
      await expect(page.getByTestId('task-result-draft')).toHaveCount(0);
      await expect(page.getByTestId('task-recovery-reason-draft')).toHaveCount(
        0,
      );
      const completed = await freshExecution(fixture.heldRecoveryTaskId);
      await expect(page.getByTestId('task-completion-result')).toHaveText(
        completed.completion.result,
      );
    },
  );
  let collaboration;
  await check(
    'P2.4 shows a real agent question alongside assigned tasks and in the owner inbox',
    async () => {
      coreCsrf = null;
      await settings();
      await display('en', 'light');
      const projectId = fixture.collaborationProjectId;
      const task = await coreApi('POST', '/tasks', {
        project_id: projectId,
        title: 'Publish the campaign brief',
        assignee_id: fixture.ownerId,
      });
      const taskPath = `/tasks/${task.id}`;
      const first = await agentQuestion(
        `${taskPath}/questions`,
        {
          addressee_id: fixture.ownerId,
          text: 'Which audience should the brief address? <em>Literal</em>',
          choices: ['Existing customers', 'New subscribers'],
          blocking: true,
        },
        task.version,
      );
      const second = await agentQuestion(
        `${taskPath}/questions`,
        {
          addressee_id: fixture.ownerId,
          text: 'Which date should the brief use?',
          blocking: true,
        },
        first.task.version,
      );
      collaboration = {
        projectId,
        task,
        first: first.question,
        second: second.question,
      };
      const inbox = await coreApi(
        'GET',
        `/projects/${projectId}/inbox-preview`,
      );
      const notification = inbox.notifications.find(
        (item) => item.question_id === first.question.id,
      );
      assert.ok(notification);
      await navigate(`#projects/${projectId}`);
      await page.getByTestId('assigned-view-open').click();
      const assigned = page.getByTestId('assigned-view');
      await expect(
        assigned.getByText(task.title, { exact: true }),
      ).toBeVisible();
      await expect(
        assigned.getByText(first.question.text, { exact: true }),
      ).toBeVisible();
      await page.getByTestId('inbox-preview-open').click();
      await expect(page.getByTestId('inbox-preview')).toBeVisible();
      await page.getByTestId(`inbox-row-${notification.id}`).click();
      const detail = page.getByTestId('question-detail');
      await expect(detail).toContainText(first.question.text);
      await expect(detail.locator('em')).toHaveCount(0);
      await scanCurrent('P2.4 inbox-linked question');
      await screenshot('question-detail-desktop-en-light.png');
    },
  );
  await check(
    'P2.4 preserves an uncertain choice answer across settings and replays the same submitted intent',
    async () => {
      const { task, first, projectId } = collaboration;
      const detail = page.getByTestId('question-detail');
      const text = 'Use the existing audience.\nKeep the original brief.';
      await detail.getByTestId('question-answer-choice').selectOption('0');
      await detail.getByTestId('question-answer-text').fill(text);
      const answerPath = `/questions/${first.id}/answers`;
      const requests = [];
      const pattern = `**/api/v1${answerPath}`;
      const handler = async (route) => {
        const request = route.request();
        if (request.method() !== 'POST') return route.continue();
        const headers = request.headers();
        requests.push({
          key: headers['idempotency-key'],
          version: headers['if-match'],
          body: request.postDataJSON(),
        });
        if (requests.length === 2)
          return route.fulfill({
            status: 429,
            json: {
              error: { code: 'rate_limited', message: 'Fixture retry limit.' },
            },
          });
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        if (requests.length === 1)
          return route.fulfill({
            status: 503,
            json: {
              error: {
                code: 'service_unavailable',
                message: 'Fixture uncertain response.',
              },
            },
          });
        assert.equal(response.headers()['idempotency-replayed'], 'true');
        await route.fulfill({ response });
      };
      await page.route(pattern, handler);
      try {
        const questionHash = new URL(page.url()).hash;
        await detail.getByTestId('question-answer-submit').click();
        await expect(detail.getByRole('alert')).toBeVisible();
        await expect(
          detail.getByTestId('question-mutation-retry'),
        ).toBeEnabled();
        const current = await coreApi('GET', `/questions/${first.id}`);
        assert.equal(current.answer_revision, 1);
        assert.equal(current.current_answer.answer, text);
        assert.equal(current.current_answer.choice, 0);
        assert.equal(
          (await freshExecution(task.id)).blocking_question_count,
          1,
        );
        await coreApi(
          'POST',
          answerPath,
          { answer: 'Fresh canonical answer' },
          current.version,
        );
        await settings();
        await display('de', 'dark');
        await navigate(questionHash);
        await expect(detail.getByTestId('question-answer-text')).toHaveValue(
          text,
        );
        await detail.getByTestId('question-mutation-retry').click();
        await expect(detail.getByRole('alert')).toBeVisible();
        await expect(detail.getByTestId('question-answer-text')).toHaveValue(
          text,
        );
        await expect(
          detail.getByTestId('question-mutation-retry'),
        ).toBeEnabled();
        await detail.getByTestId('question-mutation-retry').click();
        await expect(detail.getByTestId('question-mutation-retry')).toHaveCount(
          0,
        );
        await expect(
          detail.getByTestId('question-current-answer'),
        ).toContainText('Fresh canonical answer');
        assert.equal(requests.length, 3);
        assert.ok(requests[0].key);
        assert.deepEqual(requests[0], requests[1]);
        assert.deepEqual(requests[0], requests[2]);
        assert.deepEqual(requests[0].body, { answer: text, choice: 0 });
        assert.equal(
          (await coreApi('GET', `/questions/${first.id}`)).answer_revision,
          2,
        );
      } finally {
        await page.unroute(pattern, handler);
      }
      await openExecutionTask(task.id, projectId);
      const enabled = page.locator('button:enabled');
      await expect(page.getByTestId('task-start').and(enabled)).toHaveCount(0);
      await expect(page.getByTestId('task-done').and(enabled)).toHaveCount(0);
    },
  );
  await check(
    'P2.4 reloads canonical versions after a stale answer and keeps the typed text',
    async () => {
      const { task, second, projectId } = collaboration;
      await page.getByTestId(`question-row-${second.id}`).click();
      const detail = page.getByTestId('question-detail');
      const answer = detail.getByTestId('question-answer-text');
      const draft = 'Keep the drafted date after a conflict.';
      await answer.fill(draft);
      await coreApi(
        'POST',
        `/questions/${second.id}/answers`,
        {
          answer: 'Concurrent answer from another client',
        },
        second.version,
      );
      await detail.getByTestId('question-answer-submit').click();
      await expect(detail.getByRole('alert')).toBeVisible();
      await expect(detail.getByTestId('question-current-answer')).toContainText(
        'Concurrent answer from another client',
      );
      await expect(answer).toHaveValue(draft);
      await detail.getByTestId('question-answer-submit').click();
      await expect(detail.getByTestId('question-current-answer')).toContainText(
        draft,
      );
      assert.equal(
        (await coreApi('GET', `/questions/${second.id}`)).answer_revision,
        2,
      );
      const history = detail.getByTestId('question-history');
      await history.locator('summary').click();
      await expect(
        history.getByText('Concurrent answer from another client', {
          exact: true,
        }),
      ).toBeVisible();
      await openExecutionTask(task.id, projectId);
      await expect(page.getByTestId('task-start')).toBeEnabled();
      assert.equal((await freshExecution(task.id)).blocking_question_count, 0);
    },
  );
  await check(
    'P2.4 creates project and blocking task questions with named recipients and preserves the draft across locales',
    async () => {
      const { projectId, task: linkedTask } = collaboration;
      await settings();
      await navigate(`#projects/${projectId}`);
      await page.getByTestId('project-questions-open').click();
      await page.getByTestId('question-create-open').click();
      const authored =
        '  ¿Qué versión del dossier?\nAccent é, literal <b>texto</b> 💡';
      const field = page.getByTestId('question-text');
      const recipient = page.getByTestId('question-recipient');
      await recipient.selectOption(fixture.assignedAgentId);
      await field.fill(authored);
      await page.getByTestId('question-add-choice').click();
      await page.getByTestId('question-create-choice-0').fill('  Versión A  ');
      await expect(page.getByTestId('question-blocking')).toHaveCount(0);
      await display('es', 'light');
      await expect(field).toHaveValue(authored);
      await expect(recipient).toHaveValue(fixture.assignedAgentId);
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname ===
            `/api/v1/projects/${projectId}/questions` &&
          response.request().method() === 'POST',
      );
      await page.getByTestId('question-create-submit').click();
      const response = await saved;
      assert.equal(response.status(), 201);
      const { question, task } = await response.json();
      assert.equal(task, null);
      assert.equal(question.text, authored);
      assert.equal(question.addressee_id, fixture.assignedAgentId);
      assert.equal(question.blocking, false);
      assert.deepEqual(question.choices, ['  Versión A  ']);
      const current = await coreApi('GET', `/questions/${question.id}`);
      assert.equal(current.text, authored);

      await openExecutionTask(linkedTask.id, projectId);
      await page
        .getByTestId('task-edit-description')
        .fill('Retain this local task edit.');
      await page.getByTestId('question-create-open').click();
      await page
        .getByTestId('question-recipient')
        .selectOption(fixture.assignedAgentId);
      await page
        .getByTestId('question-text')
        .fill('Confirm the publication time.');
      await page.getByTestId('question-blocking').check();
      const before = await freshExecution(linkedTask.id);
      const concurrentTitle = 'Publish the revised campaign brief';
      await coreApi(
        'PATCH',
        `/tasks/${linkedTask.id}`,
        { title: concurrentTitle },
        before.version,
      );
      const stale = commandResponse(linkedTask.id, 'questions');
      await page.getByTestId('question-create-submit').click();
      assert.equal((await stale).status(), 409);
      await expect(
        page.getByTestId('questions-panel').getByRole('alert'),
      ).toBeVisible();
      await expect(page.getByTestId('question-text')).toHaveValue(
        'Confirm the publication time.',
      );
      await expect(page.getByTestId('task-save')).toBeDisabled();
      await page.getByTestId('task-conflict-keep').click();
      await expect(page.getByTestId('task-edit-title')).toHaveValue(
        concurrentTitle,
      );
      await page.getByTestId('task-save').click();
      await expect(page.getByTestId('task-detail-notice')).toBeVisible();
      const metadata = await freshExecution(linkedTask.id);
      assert.equal(metadata.title, concurrentTitle);
      assert.equal(metadata.description, 'Retain this local task edit.');
      const next = commandResponse(linkedTask.id, 'questions');
      await page.getByTestId('question-create-submit').click();
      const created = await next;
      assert.equal(created.status(), 201);
      const linked = await created.json();
      assert.equal(linked.task.blocking_question_count, 1);
      assert.equal(linked.question.task_id, linkedTask.id);
      assert.equal(linked.question.blocking, true);
    },
  );
  await check(
    'P2.4 inbox and protected question links work on a narrow French dark layout',
    async () => {
      const { projectId, first } = collaboration;
      await settings();
      await display('fr', 'dark');
      const viewport = page.viewportSize();
      assert.ok(viewport);
      await page.setViewportSize({ width: 390, height: 844 });
      try {
        await navigate(`#projects/${projectId}/inbox`);
        const inbox = page.getByTestId('inbox-preview');
        await expect(inbox).toBeVisible();
        const row = inbox.locator(
          `a[href="#projects/${projectId}/questions/${first.id}"]`,
        );
        await expect(row).toBeVisible();
        await noOverflow();
        await scanCurrent('P2.4 inbox preview');
        await screenshot('question-inbox-phone-fr-dark.png');
        await row.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('question-detail')).toContainText(
          first.text,
        );
        await noOverflow();
        await scanCurrent('P2.4 answered question');
        await screenshot('question-answered-phone-fr-dark.png');

        await navigate(`#projects/${fixture.projectId}/questions/${first.id}`);
        await expect(page.getByRole('alert')).toBeVisible();
        await expect(page.getByText(first.text, { exact: true })).toHaveCount(
          0,
        );
      } finally {
        await page.setViewportSize(viewport);
      }
    },
  );
  await check(
    'P4.1 project settings save repository metadata and run lifecycle actions',
    async () => {
      const item = await coreApi('POST', '/projects', {
        name: 'P4 search Cedar project',
      });
      const path = `#projects/${item.id}`;
      await navigate(`${path}/manage`);
      await expect(page.getByTestId('project-manage-view')).toBeVisible();
      await page
        .getByTestId('project-setting-repo_url')
        .fill('https://example.test/cedar.git');
      await page
        .getByTestId('project-setting-repo_default_branch')
        .fill('main');
      await page.getByTestId('project-manage-save').click();
      await expect(page.getByTestId('project-manage-saved')).toBeVisible();
      const edited = await coreApi('GET', `/projects/${item.id}`);
      assert.equal(edited.repo_url, 'https://example.test/cedar.git');
      await page.getByTestId('project-pause').click();
      await expect(page.getByTestId('project-resume')).toBeVisible();
      await page.getByTestId('project-archive').click();
      await page.getByTestId('project-archive-confirm').click();
      await expect(page.getByTestId('project-unarchive-active')).toBeVisible();
      await expect(page.getByTestId('project-setting-name')).toBeDisabled();
      assert.equal(
        (await coreApi('GET', `/projects/${item.id}`)).status,
        'archived',
      );
      await page.getByTestId('project-unarchive-active').click();
      await expect(page.getByTestId('project-pause')).toBeVisible();
      assert.equal(
        (await coreApi('GET', `/projects/${item.id}`)).status,
        'active',
      );
      await scanCurrent('P4.1 project settings');
    },
  );
  await check(
    'P4.1 home opens an assigned task and search finds scoped records in all four languages',
    async () => {
      const projects = await coreApi('GET', '/projects?limit=100');
      const target = projects.projects.find(
        (item) => item.name === 'P4 search Cedar project',
      );
      assert.ok(target);
      const task = await coreApi('POST', '/tasks', {
        project_id: target.id,
        title: 'P4 search Cedar task',
      });
      const idea = await coreApi('POST', `/projects/${target.id}/ideas`, {
        title: 'P4 search Cedar idea',
      });
      const { question } = await coreApi(
        'POST',
        `/projects/${target.id}/questions`,
        { text: 'P4 search Cedar question', addressee_id: fixture.ownerId },
      );
      const assigned = await coreApi('POST', '/tasks', {
        project_id: fixture.projectId,
        title: 'P4 home assigned task',
        assignee_id: fixture.ownerId,
        priority: 'urgent',
        position: 0,
      });
      await page.getByTestId('nav-home').click();
      await expect(page.getByTestId('home-projects')).toBeVisible();
      await expect(page.getByTestId('home-questions')).toBeVisible();
      await screenshot('p41-home.png');
      await page.getByTestId(`home-task-${assigned.id}`).click();
      await expect(page.getByTestId('task-edit-form')).toBeVisible();
      await page.getByTestId('nav-search').click();
      await page.getByTestId('search-input').fill('CEDAR');
      await page.getByTestId('search-submit').click();
      for (const [kind, id] of [
        ['project', target.id],
        ['task', task.id],
        ['idea', idea.id],
        ['question', question.id],
      ])
        await expect(
          page.getByTestId(`search-result-${kind}-${id}`),
        ).toBeVisible();
      for (const [index, locale] of locales.entries()) {
        await display(locale, index % 2 ? 'dark' : 'light');
        await expect(page.getByTestId('search-input')).toHaveValue('CEDAR');
        await expect(
          page.getByTestId(`search-result-task-${task.id}`),
        ).toBeVisible();
        await scanCurrent(`P4.1 search ${locale}`);
        if (locale === 'en') await screenshot('p41-search.png');
      }
      await page.getByTestId(`search-result-task-${task.id}`).click();
      await expect(page.getByTestId('task-edit-form')).toBeVisible();
    },
  );
  await check(
    'P4.1 home action overview groups answerable questions and canonical ready work',
    async () => {
      const resumable = await coreApi('POST', '/tasks', {
        project_id: fixture.projectId,
        title: 'P4 home resumable task',
        assignee_id: fixture.ownerId,
      });
      const claimed = await coreApi(
        'POST',
        `/tasks/${resumable.id}/claim`,
        {},
        resumable.version,
      );
      assert.equal(claimed.lifecycle, 'in_progress');
      const resumed = await coreApi(
        'POST',
        `/tasks/${resumable.id}/release`,
        { generation: claimed.active_claim.generation },
        claimed.version,
      );
      assert.equal(resumed.lifecycle, 'in_progress');
      assert.equal(resumed.active_claim, null);
      const ready = await coreApi('POST', '/tasks', {
        project_id: fixture.projectId,
        title: 'P4 home ready task',
        assignee_id: fixture.ownerId,
      });
      const blocked = await coreApi('POST', '/tasks', {
        project_id: fixture.projectId,
        title: 'P4 home blocked task',
        assignee_id: fixture.ownerId,
      });
      const blockedNow = await coreApi(
        'PUT',
        `/tasks/${blocked.id}/blocker`,
        { reason: 'P4 home manual blocker' },
        blocked.version,
      );
      assert.ok(blockedNow.manual_blocker);
      const foreign = await coreApi('POST', '/tasks', {
        project_id: fixture.projectId,
        title: 'P4 home foreign task',
        assignee_id: fixture.assignedAgentId,
      });
      const unassigned = await coreApi('POST', '/tasks', {
        project_id: fixture.projectId,
        title: 'P4 home unassigned task',
      });
      const { question: answerable } = await coreApi(
        'POST',
        `/projects/${fixture.projectId}/questions`,
        { text: 'P4 home answerable question', addressee_id: fixture.ownerId },
      );
      const { question: agentQuestion } = await coreApi(
        'POST',
        `/projects/${fixture.projectId}/questions`,
        {
          text: 'P4 home agent question',
          addressee_id: fixture.assignedAgentId,
        },
      );
      await page.getByTestId('nav-home').click();
      await expect(page.getByTestId('home-next')).toBeVisible();
      await expect(
        page
          .getByTestId('home-next-resume')
          .getByTestId(`home-next-task-${resumed.id}`),
      ).toBeVisible();
      await expect(
        page
          .getByTestId('home-next-ready')
          .getByTestId(`home-next-task-${ready.id}`),
      ).toBeVisible();
      await expect(
        page
          .getByTestId('home-next-ready')
          .getByTestId(`home-next-task-${unassigned.id}`),
      ).toBeVisible();
      await expect(
        page.getByTestId(`home-next-task-${blocked.id}`),
      ).toHaveCount(0);
      await expect(
        page.getByTestId(`home-next-task-${foreign.id}`),
      ).toHaveCount(0);
      await expect(
        page
          .getByTestId('home-next-answer')
          .getByTestId(`home-next-question-${answerable.id}`),
      ).toBeVisible();
      await expect(
        page.getByTestId(`home-next-question-${agentQuestion.id}`),
      ).toHaveCount(0);
      await page.getByTestId(`home-next-task-${resumed.id}`).click();
      await expect(page.getByTestId('task-edit-form')).toBeVisible();
      await page.getByTestId('nav-home').click();
      await page.getByTestId(`home-next-question-${answerable.id}`).click();
      await expect(page.getByTestId('question-detail')).toBeVisible();
    },
  );
  await check(
    'P4.1 idea editing conversion trash restoration and project activity use the canonical records',
    async () => {
      const target = await coreApi('POST', '/projects', {
        name: 'P4 ideas browser project',
      });
      const path = `#projects/${target.id}`;
      await navigate(`${path}/ideas`);
      await expect(page.getByTestId('ideas-view')).toBeVisible();
      await page.getByTestId('idea-create-title').fill('P4 first browser idea');
      await page
        .getByTestId('idea-create-description')
        .fill('  Authored idea details  ');
      await page.getByTestId('idea-create-submit').click();
      const first = page
        .getByTestId('ideas-view')
        .locator('a')
        .filter({ hasText: 'P4 first browser idea' });
      await first.click();
      const ideaPath = new URL(page.url()).hash;
      await page.getByTestId('idea-edit-open').click();
      await page
        .getByTestId('idea-edit-title')
        .fill('P4 idea ready to convert');
      await page.getByTestId('idea-edit-submit').click();
      await expect(page.getByTestId('idea-detail')).toContainText(
        'P4 idea ready to convert',
      );
      await page.getByTestId('idea-convert').click();
      await expect(page.getByTestId('task-edit-form')).toBeVisible();
      await expect(page.getByTestId('task-edit-title')).toHaveValue(
        'P4 idea ready to convert',
      );
      await navigate(ideaPath);
      await expect(page.getByTestId('idea-convert')).toHaveCount(0);
      await page.getByTestId('idea-task-open').click();
      await expect(page.getByTestId('task-edit-title')).toHaveValue(
        'P4 idea ready to convert',
      );
      const second = await coreApi('POST', `/projects/${target.id}/ideas`, {
        title: 'P4 recoverable idea',
      });
      await navigate(`${path}/ideas/${second.id}`);
      await page.getByTestId('idea-trash').click();
      await page.getByTestId('idea-restore').click();
      await expect(page.getByTestId('idea-convert')).toBeVisible();
      await scanCurrent('P4.1 idea details');
      await navigate(`${path}/activity`);
      await expect(
        page
          .getByTestId('activity-view')
          .locator('[data-testid^="activity-row-"]')
          .first(),
      ).toBeVisible();
      await noOverflow();
      await scanCurrent('P4.1 project activity');
      await screenshot('p41-activity.png');
    },
  );
  await check(
    'P4.1 task hierarchy, flat view, blockers and comments share the same records',
    async () => {
      const target = await coreApi('POST', '/projects', {
        name: 'P4 hierarchy browser project',
      });
      const path = `#projects/${target.id}`;
      const parent = await coreApi('POST', '/tasks', {
        project_id: target.id,
        title: 'P4 parent task',
      });
      await navigate(path);
      await taskDetail(parent.id);
      await page.getByTestId('task-new-subtask').click();
      await page.getByTestId('task-subtask-title').fill('P4 child task');
      await page.getByTestId('task-subtask-submit').click();
      await expect(
        page
          .getByTestId('task-detail-dialog')
          .getByText('P4 child task', { exact: true }),
      ).toBeVisible();
      const children = await coreApi(
        'GET',
        `/tasks?project_id=${target.id}&parent_id=${parent.id}`,
      );
      assert.equal(children.tasks.length, 1);
      await backToTasks();
      const expand = page.getByTestId(`task-expand-${parent.id}`);
      await expect(expand).toHaveAttribute('aria-expanded', 'true');
      await expand.click();
      await expect(expand).toHaveAttribute('aria-expanded', 'false');
      await expand.click();
      await taskDetail(children.tasks[0].id);
      await page.getByTestId('task-planning-open').click();
      await page.getByTestId('task-blocker-reason').fill('Waiting for review');
      await page.getByTestId('task-blocker-submit').click();
      await expect(page.getByTestId('task-manual-blocked')).toContainText(
        'Waiting for review',
      );
      await page.getByTestId('task-blocker-clear').click();
      await expect(page.getByTestId('task-manual-blocked')).toHaveCount(0);
      const before = await coreApi('GET', `/tasks/${children.tasks[0].id}`);
      await page
        .getByTestId('task-comment-text')
        .fill('P4 ordinary browser comment');
      await page.getByTestId('task-comment-submit').click();
      await expect(page.getByTestId('task-comments')).toContainText(
        'P4 ordinary browser comment',
      );
      assert.equal(
        (await coreApi('GET', `/tasks/${before.id}`)).version,
        before.version,
      );
      await noOverflow();
      await scanCurrent('P4.1 task hierarchy and comments');
      await backToTasks();
      await page.getByTestId('task-list-mode').selectOption('flat');
      await settings();
      await navigate(path);
      await expect(page.getByTestId('task-list-mode')).toHaveValue('flat');
      await taskDetail(children.tasks[0].id);
      await expect(page.getByTestId('task-comments')).toContainText(
        'P4 ordinary browser comment',
      );
    },
  );
  await check(
    'P4.2 mouse drag, keyboard drag and explicit actions move the same canonical task between board and list',
    async () => {
      const project = await coreApi('POST', '/projects', {
        name: 'P4.2 shared board interaction',
      });
      const anchor = await coreApi('POST', '/tasks', {
        project_id: project.id,
        title: 'Mouse insertion anchor',
        position: 100,
      });
      const subject = await coreApi('POST', '/tasks', {
        project_id: project.id,
        title: 'Same task across input methods',
        description: 'One task record and one visible task number.',
        position: 200,
      });
      await page.setViewportSize({ width: 1440, height: 960 });
      await navigate(`#projects/${project.id}`);
      await taskDetail(subject.id);
      await expect(page.getByTestId('task-edit-description')).toHaveValue(
        subject.description,
      );
      await backToTasks();
      await openKanban(project.id);
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([anchor.id, subject.id]);
      const handle = kanbanHandle(subject.id);
      const before = page.getByTestId(`kanban-drop-before-${anchor.id}`);
      await handle.scrollIntoViewIfNeeded();
      const [sourceX, sourceY] = await targetCentre(handle);
      await page.mouse.move(sourceX, sourceY);
      const mouseMove = commandResponse(subject.id, 'move');
      await page.mouse.down();
      try {
        await page.mouse.move(sourceX, sourceY - 12, { steps: 3 });
        const [x, y] = await targetCentre(before);
        await page.mouse.move(x, y, { steps: 10 });
        await expect(before).toHaveAttribute('data-current', 'true');
      } finally {
        await page.mouse.up();
      }
      const mouseResponse = await mouseMove;
      assert.deepEqual(submitted(mouseResponse).body.relative, {
        task_id: anchor.id,
        version: anchor.version,
        side: 'before',
      });
      const reordered = await verifyKanbanWrite(mouseResponse, subject);
      assert.equal(reordered.lifecycle, 'open');
      assert.deepEqual(await manualTaskIds(project.id), [
        subject.id,
        anchor.id,
      ]);
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([subject.id, anchor.id]);

      await expect(handle).toHaveAttribute('aria-disabled', 'false');
      await handle.focus();
      const keyboardReorder = commandResponse(subject.id, 'move');
      await page.keyboard.press('Space');
      await page.keyboard.press('ArrowDown');
      await expect(
        page.getByTestId(`kanban-drop-after-${anchor.id}`),
      ).toHaveAttribute('data-current', 'true');
      await page.keyboard.press('Space');
      const keyboardResponse = await keyboardReorder;
      assert.equal(submitted(keyboardResponse).body.relative.side, 'after');
      const keyboardOrdered = await verifyKanbanWrite(
        keyboardResponse,
        reordered,
      );
      assert.deepEqual(await manualTaskIds(project.id), [
        anchor.id,
        subject.id,
      ]);
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([anchor.id, subject.id]);

      const actionReorder = commandResponse(subject.id, 'move');
      await kanbanAction(subject, 'move-up');
      const actionOrdered = await verifyKanbanWrite(
        await actionReorder,
        keyboardOrdered,
      );
      assert.deepEqual(await manualTaskIds(project.id), [
        subject.id,
        anchor.id,
      ]);
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([subject.id, anchor.id]);

      await expect(handle).toHaveAttribute('aria-disabled', 'false');
      await handle.focus();
      await page.keyboard.press('Space');
      await expect(handle).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('ArrowRight');
      await expect(kanbanColumn('in_progress')).toHaveAttribute(
        'data-current',
        'true',
      );
      await page.keyboard.press('Escape');
      await expect(handle).toBeFocused();
      await expect(handle).toHaveAttribute('aria-pressed', 'false');
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([subject.id, anchor.id]);
      assert.equal(
        (await freshExecution(subject.id)).version,
        actionOrdered.version,
      );

      const keyboardMove = commandResponse(subject.id, 'claim');
      await page.keyboard.press('Space');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Space');
      const claimed = await verifyKanbanWrite(
        await keyboardMove,
        actionOrdered,
      );
      assert.equal(claimed.lifecycle, 'in_progress');
      assert.equal(claimed.assignee_id, fixture.ownerId);
      assert.ok(claimed.active_claim?.generation);
      await expect.poll(() => kanbanIds('in_progress')).toEqual([subject.id]);

      const actionMove = commandResponse(subject.id, 'complete');
      await kanbanAction(subject, 'move-to-done');
      const actionResponse = await actionMove;
      assert.equal(submitted(actionResponse).body.mode, 'claimed');
      assert.equal(
        submitted(actionResponse).body.generation,
        claimed.active_claim.generation,
      );
      const completed = await verifyKanbanWrite(actionResponse, claimed);
      assert.equal(completed.lifecycle, 'done');
      assert.equal(completed.active_claim, null);
      assert.equal(completed.description, subject.description);
      await expect.poll(() => kanbanIds('done')).toEqual([subject.id]);
      await expect(kanbanCard(subject.id)).toHaveCount(1);
      await display('en', 'light');
      await noOverflow();
      await scanCurrent('P4.2 desktop Kanban');
      await screenshot('p42-kanban-desktop.png');

      await page.getByTestId('task-surface').selectOption('list');
      await page.getByTestId('task-lifecycle-filter').selectOption('done');
      await taskDetail(subject.id);
      await expect(page.getByTestId('task-edit-title')).toHaveValue(
        subject.title,
      );
      await expect(page.getByTestId('task-edit-description')).toHaveValue(
        subject.description,
      );
      await backToTasks();
      await page.getByTestId('task-surface').selectOption('board');
      await expect.poll(() => kanbanIds('done')).toEqual([subject.id]);
      await page.getByTestId(`kanban-open-${subject.id}`).click();
      await expect(page.getByTestId('task-edit-title')).toHaveValue(
        subject.title,
      );
    },
  );
  await check(
    'P4.2 visible ordering and hierarchy actions persist, priority sorting gates reordering, and stale moves roll back',
    async () => {
      const project = await coreApi('POST', '/projects', {
        name: 'P4.2 Kanban order and conflicts',
      });
      const parent = await coreApi('POST', '/tasks', {
        project_id: project.id,
        title: 'Potential parent task',
        position: 100,
      });
      const subject = await coreApi('POST', '/tasks', {
        project_id: project.id,
        title: 'Task offered for ordering',
        priority: 'urgent',
        position: 200,
      });
      await openKanban(project.id);
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([parent.id, subject.id]);
      const up = commandResponse(subject.id, 'move');
      await kanbanAction(subject, 'move-up');
      const movedUp = await verifyKanbanWrite(await up, subject);
      assert.deepEqual(await manualTaskIds(project.id), [
        subject.id,
        parent.id,
      ]);
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([subject.id, parent.id]);

      const down = commandResponse(subject.id, 'move');
      await kanbanAction(subject, 'move-down');
      const movedDown = await verifyKanbanWrite(await down, movedUp);
      assert.deepEqual(await manualTaskIds(project.id), [
        parent.id,
        subject.id,
      ]);
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([parent.id, subject.id]);

      const indent = commandResponse(subject.id, 'move');
      await kanbanAction(subject, 'indent');
      const nested = await verifyKanbanWrite(await indent, movedDown);
      assert.equal(nested.parent_id, parent.id);
      assert.equal((await freshExecution(parent.id)).child_count, 1);
      const outdent = commandResponse(subject.id, 'move');
      await kanbanAction(subject, 'outdent');
      const root = await verifyKanbanWrite(await outdent, nested);
      assert.equal(root.parent_id, null);
      assert.equal((await freshExecution(parent.id)).child_count, 0);

      const baseline = await manualTaskIds(project.id);
      await page.getByTestId('kanban-sort').selectOption('priority');
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([subject.id, parent.id]);
      await kanbanCard(subject.id)
        .getByTestId(`kanban-actions-${subject.id}`)
        .click();
      for (const action of ['move-up', 'move-down'])
        await expect(
          kanbanCard(subject.id).getByTestId(`kanban-${action}`),
        ).toBeDisabled();
      await kanbanCard(subject.id)
        .getByTestId(`kanban-actions-${subject.id}`)
        .click();
      assert.deepEqual(await manualTaskIds(project.id), baseline);
      await page.getByTestId('kanban-sort').selectOption('manual');
      await expect.poll(() => kanbanIds('open')).toEqual(baseline);

      const concurrent = await coreApi(
        'PATCH',
        `/tasks/${subject.id}`,
        { title: 'Another writer changed this title' },
        root.version,
      );
      let release, held;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const observed = new Promise((resolve) => {
        held = resolve;
      });
      const pattern = `**${commandPath(subject.id, 'move')}`;
      const handler = async (route) => {
        const response = await route.fetch();
        held(response);
        await gate;
        await route.fulfill({ response });
      };
      await page.route(pattern, handler);
      try {
        const refused = commandResponse(subject.id, 'move');
        await kanbanAction(
          subject,
          baseline[0] === subject.id ? 'move-down' : 'move-up',
        );
        const stale = await bounded(observed);
        assert.equal(stale.status(), 409);
        assert.equal((await stale.json()).error.code, 'conflict_stale_version');
        await expect
          .poll(() => kanbanIds('open'))
          .toEqual([...baseline].reverse());
        release();
        assert.equal((await refused).status(), 409);
        await expect(
          page.locator('.kanban-section').getByRole('alert'),
        ).toBeVisible();
        await expect.poll(() => kanbanIds('open')).toEqual(baseline);
        await expect(kanbanCard(subject.id)).toContainText(concurrent.title);
        assert.deepEqual(await freshExecution(subject.id), concurrent);
      } finally {
        release();
        await page.unroute(pattern, handler);
      }
      await display('fr', 'dark');
      await page.setViewportSize({ width: 820, height: 1180 });
      await noOverflow();
      await scanCurrent('P4.2 tablet Kanban and stale move');
      await screenshot('p42-kanban-tablet.png');
    },
  );
  await check(
    'P4.2 a Chromium touch hold and drag reorders the same task on the server',
    async () => {
      const project = await coreApi('POST', '/projects', {
        name: 'P4.2 touch interaction',
      });
      const anchor = await coreApi('POST', '/tasks', {
        project_id: project.id,
        title: 'Touch insertion anchor',
        position: 100,
      });
      const subject = await coreApi('POST', '/tasks', {
        project_id: project.id,
        title: 'Task moved by emulated touch',
        position: 200,
      });
      const touchContext = await newContext({
        storageState: await context.storageState(),
        hasTouch: true,
        isMobile: true,
        viewport: { width: 820, height: 1180 },
      });
      const touchPage = await touchContext.newPage();
      observe(touchPage);
      try {
        await openKanban(project.id, touchPage);
        await expect
          .poll(() => kanbanIds('open', touchPage))
          .toEqual([anchor.id, subject.id]);
        const touchMove = commandResponse(subject.id, 'move', touchPage);
        await touchDrag(
          touchContext,
          touchPage,
          kanbanHandle(subject.id, touchPage),
          touchPage.getByTestId(`kanban-drop-before-${anchor.id}`),
        );
        await verifyKanbanWrite(await touchMove, subject);
        assert.deepEqual(await manualTaskIds(project.id), [
          subject.id,
          anchor.id,
        ]);
        await expect
          .poll(() => kanbanIds('open', touchPage))
          .toEqual([subject.id, anchor.id]);
      } finally {
        await touchContext.close();
      }
    },
  );
  let responsiveProject, responsiveAnchor, responsiveTask, responsiveTouch;
  await check(
    'tablet layouts and a narrow Safari-sized window keep the board contained with translated controls',
    async () => {
      context = await newContext({
        hasTouch: true,
        isMobile: true,
        viewport: { width: 820, height: 1180 },
      });
      page = await context.newPage();
      coreCsrf = null;
      observe(page);
      await page.goto(fixture.origin, { waitUntil: 'domcontentloaded' });
      await signIn();
      responsiveProject = await coreApi('POST', '/projects', {
        name: 'responsive workspace',
      });
      const create = (title, position) =>
        coreApi('POST', '/tasks', {
          project_id: responsiveProject.id,
          title,
          position,
        });
      responsiveAnchor = await create('Review the launch checklist', 100);
      responsiveTask = await create(
        'Verify a long task title wraps naturally in the available Kanban column',
        200,
      );
      responsiveTouch = await create('Move this card by touch', 300);
      const complete = await create('Collect design feedback', 400);
      await coreApi(
        'POST',
        `/tasks/${complete.id}/complete`,
        { mode: 'quick', result: '' },
        complete.version,
      );
      await openKanban(responsiveProject.id);
      await expect
        .poll(() => kanbanIds('open'))
        .toEqual([responsiveAnchor.id, responsiveTask.id, responsiveTouch.id]);
      const navigation = page.getByTestId('kanban-column-navigation');
      const board = page.getByTestId('kanban-board');
      for (const scenario of [
        {
          name: 'landscape',
          width: 1180,
          height: 820,
          locale: 'en',
          theme: 'light',
          labels: ['Show Done', 'Show Open'],
          compact: false,
        },
        {
          name: 'portrait',
          width: 820,
          height: 1180,
          locale: 'de',
          theme: 'dark',
          labels: ['Spalte Erledigt anzeigen', 'Spalte Offen anzeigen'],
          compact: true,
        },
        {
          name: 'narrow-window',
          width: 540,
          height: 820,
          locale: 'es',
          theme: 'dark',
          labels: [
            'Mostrar la columna Completada',
            'Mostrar la columna Abierta',
          ],
          compact: true,
        },
        {
          name: 'phone',
          width: 390,
          height: 844,
          locale: 'fr',
          theme: 'light',
          labels: [
            'Afficher la colonne Terminée',
            'Afficher la colonne Ouverte',
          ],
          compact: true,
        },
      ]) {
        const { name, width, height, locale, theme, labels, compact } =
          scenario;
        await page.setViewportSize({ width, height });
        await display(locale, theme);
        if (compact) {
          await expect(navigation).toBeVisible();
          await expect(kanbanJump('done')).toHaveAccessibleName(labels[0]);
          await expect(kanbanJump('open')).toHaveAccessibleName(labels[1]);
          await assertMinimumTarget(kanbanJump('done'));
          await kanbanJump('done').tap();
          await expect.poll(() => kanbanColumnInView('done')).toBe(true);
          assert.equal(await page.evaluate(() => window.scrollX), 0);
          await kanbanJump('open').tap();
        } else {
          await expect(navigation).toBeHidden();
          await expect.poll(() => kanbanColumnInView('cancelled')).toBe(true);
        }
        await expect.poll(() => kanbanColumnInView('open')).toBe(true);
        for (const id of [
          'locale-select',
          'theme-select',
          'task-surface',
          'kanban-sort',
        ])
          await assertMinimumTarget(page.getByTestId(id));
        await selectedLabelsFit();
        await assertMinimumTarget(kanbanHandle(responsiveTask.id));
        assert.equal(
          await board.evaluate(
            (element) => getComputedStyle(element).scrollBehavior,
          ),
          'auto',
        );
        await noOverflow();
        await scanCurrent(`P4.3 board ${name}`);
        await screenshot(`p43-${browserType.name()}-board-${name}.png`);
      }
      await page.setViewportSize({ width: 540, height: 820 });
      await display('de', 'dark');
      await page.locator('html').evaluate((element) => {
        element.style.fontSize = '200%';
      });
      try {
        await expect(navigation).toBeVisible();
        await kanbanJump('done').tap();
        await expect.poll(() => kanbanColumnInView('done')).toBe(true);
        await noOverflow();
        await selectedLabelsFit();
        await scanCurrent('narrow board at 200% text');
        await screenshot(`p43-${browserType.name()}-board-text-200.png`);
      } finally {
        await page.locator('html').evaluate((element) => {
          element.style.fontSize = '';
        });
      }
    },
    { responsive: true },
  );
  await check(
    'artifact references create, page older rows and delete through the responsive task route',
    async () => {
      const task = await coreApi('POST', '/tasks', {
        project_id: fixture.projectId,
        title: 'Artifact reference browser fixture',
      });
      const taskId = task.id;
      const referenceUrl = (suffix) =>
        `https://example.test/references/${suffix}`;
      const legacyPullRequestUrl =
        'https://github.com/abbottis/ArkeBraid/pull/123';
      const taskVersion = async () =>
        (await coreApi('GET', `/tasks/${taskId}`)).version;
      const createReference = async (body) => {
        const version = await taskVersion();
        return coreApi('POST', `/tasks/${taskId}/references`, body, version);
      };
      const referenceBody = (kind, target) => ({
        kind,
        url: target,
        progress_id: null,
        title: '',
        label: null,
        source: 'user',
        revision: null,
        commit: null,
        version: null,
      });
      for (let index = 0; index < 10; index += 1) {
        await createReference(
          referenceBody('document_url', referenceUrl(`seeded-${index}`)),
        );
      }
      await createReference(
        referenceBody('pull_request', legacyPullRequestUrl),
      );
      try {
        await navigate(`#projects/${fixture.projectId}/tasks/${taskId}`);
        const artifactPanel = page.locator('details.task-planning').filter({
          has: page.getByTestId('task-artifact-references-open'),
        });
        const artifactSummary = artifactPanel.getByTestId(
          'task-artifact-references-open',
        );
        await expect(artifactSummary).toBeVisible();
        await artifactSummary.click();
        await expect(artifactPanel).toHaveJSProperty('open', true);
        await expect(
          artifactPanel.getByTestId('task-artifact-reference-form'),
        ).toBeVisible();
        const items = artifactPanel.locator('.task-link-list > li');
        await expect(items).toHaveCount(10);
        await expect(
          artifactPanel.getByTestId('task-artifact-references-load-more'),
        ).toBeVisible();
        await display('en', 'dark');
        const legacyItem = items.filter({
          hasText: 'abbottis/ArkeBraid#123',
        });
        await expect(legacyItem).toHaveCount(1);
        await expect(legacyItem.getByRole('link')).toHaveAttribute(
          'href',
          legacyPullRequestUrl,
        );
        await expect(
          legacyItem.getByText('Pull request', { exact: true }),
        ).toBeVisible();
        await display('de', 'dark');
        const linksPanel = page.locator('details.task-planning').filter({
          has: page.getByTestId('task-links-open'),
        });
        await linksPanel.getByTestId('task-links-open').click();
        await expect(
          linksPanel.getByText('abbottis/ArkeBraid#123'),
        ).toBeVisible();
        await artifactPanel
          .getByTestId('task-artifact-reference-input')
          .fill(referenceUrl('ui-created'));
        await artifactPanel
          .getByTestId('task-artifact-reference-submit')
          .click();
        await expect(
          artifactPanel.getByText(referenceUrl('ui-created')),
        ).toBeVisible();
        await expect(
          artifactPanel.getByText(referenceUrl('seeded-0')),
        ).toHaveCount(0);
        await artifactPanel
          .getByTestId('task-artifact-references-load-more')
          .click();
        await expect(items).toHaveCount(12);
        await expect(
          artifactPanel.getByText(referenceUrl('seeded-0')),
        ).toBeVisible();
        const createdItem = items.filter({
          hasText: referenceUrl('ui-created'),
        });
        await createdItem.getByTestId('task-artifact-reference-remove').click();
        await expect(
          artifactPanel.getByText(referenceUrl('ui-created')),
        ).toHaveCount(0);
        // Both the artifact and legacy panels are open for the accessibility scan.
        await scanCurrent('core-artifact-reference-panel');
        // WP15: the estimate is its own explicitly opened disclosure inside task
        // planning. Nothing is read or rendered while it stays closed.
        await display('en', 'dark');
        const planningPanel = page.locator('details.task-planning').filter({
          has: page.getByTestId('task-planning-open'),
        });
        const planningSummary = planningPanel.getByTestId('task-planning-open');
        await expect(planningSummary).toBeVisible();
        await assertMinimumTarget(planningSummary);
        await planningSummary.focus();
        await page.keyboard.press('Enter');
        await expect(planningPanel).toHaveJSProperty('open', true);
        const estimatePanel = planningPanel
          .locator('details.task-estimate-details')
          .first();
        const estimateSummary = estimatePanel.getByTestId('task-estimate-open');
        await expect(estimateSummary).toBeVisible();
        await assertMinimumTarget(estimateSummary);
        // No projection is rendered, so nothing was fetched while it was closed.
        await expect(
          estimatePanel.getByTestId('task-estimate-value'),
        ).toHaveCount(0);
        await estimateSummary.click();
        await expect(estimatePanel).toHaveJSProperty('open', true);
        // Unknown is distinct from a known zero.
        await expect(
          estimatePanel.getByTestId('task-estimate-value'),
        ).toContainText('Unknown');
        const estimateInput = estimatePanel.getByTestId('task-estimate-input');
        const estimateSave = estimatePanel.getByTestId('task-estimate-save');
        const estimateClear = estimatePanel.getByTestId('task-estimate-clear');
        for (const control of [estimateInput, estimateSave, estimateClear])
          await assertMinimumTarget(control);
        await expect(estimateClear).toBeDisabled();
        // An explicit zero is a real value and its own versioned command.
        const versionBeforeSave = await taskVersion();
        await estimateInput.fill('0');
        await expect(estimateSave).toBeEnabled();
        await estimateSave.click();
        await expect(
          estimatePanel.getByTestId('task-estimate-value'),
        ).toContainText('0 min');
        expect(await taskVersion()).toBe(versionBeforeSave + 1);
        // Clearing is a separate ordinary CSRF/ETag command on the new version.
        await expect(estimateClear).toBeEnabled();
        await estimateClear.click();
        await expect(
          estimatePanel.getByTestId('task-estimate-value'),
        ).toContainText('Unknown');
        expect(await taskVersion()).toBe(versionBeforeSave + 2);
        // The surrounding task detail is unchanged and still usable.
        await expect(page.getByTestId('task-detail-dialog')).toBeVisible();
        await expect(page.getByTestId('task-edit-title')).toHaveValue(
          task.title,
        );
        await noOverflow();
        await scanCurrent('core-estimate-panel');
        console.log(
          'PASS WP15 estimate opens explicitly, keeps unknown apart from zero and clears with its own versioned command',
        );
      } finally {
        const version = await taskVersion();
        await coreApi('DELETE', `/tasks/${taskId}`, undefined, version);
      }
      // Restore de/dark and the narrow Kanban context the touch case relies on.
      await display('de', 'dark');
      await page.setViewportSize({ width: 540, height: 820 });
      await openKanban(responsiveProject.id);
    },
    { responsive: true },
  );
  await check(
    'touch opens task detail, the modal contains keyboard focus and restoring the viewport preserves the draft',
    async () => {
      await page.setViewportSize({ width: 820, height: 1180 });
      await display('en', 'light');
      const trigger = page.getByTestId(`kanban-open-${responsiveTask.id}`);
      const detail = page.getByTestId('task-detail-dialog');
      const title = page.getByTestId('task-edit-title');
      const draft = 'Retain this draft through an iPad layout change';
      const back = page.locator('.task-detail > button.back-link');
      const inModal = () =>
        detail.evaluate((element) => element.matches(':modal'));
      await kanbanJump('open').tap();
      await trigger.tap();
      await expect(title).toHaveValue(responsiveTask.title);
      await expect.poll(inModal).toBe(true);
      await expect(detail).toHaveAccessibleName(/task/i);
      assert.ok(
        await detail.evaluate((element) =>
          element.contains(document.activeElement),
        ),
      );
      await assertMinimumTarget(back);
      await assertModalFocusBoundary(detail, back);
      await title.fill(draft);
      await noOverflow();
      await scanCurrent('tablet detail sheet');
      await screenshot(`p43-${browserType.name()}-tablet-detail.png`);

      await page.setViewportSize({ width: 540, height: 820 });
      await expect.poll(inModal).toBe(true);
      await expect(title).toHaveValue(draft);
      const box = await detail.boundingBox();
      assert.ok(box && box.x <= 1 && box.width >= 539);
      await scanCurrent('narrow fullscreen task detail');
      await screenshot(`p43-${browserType.name()}-narrow-detail.png`);

      await page.setViewportSize({ width: 1440, height: 960 });
      await expect(title).toHaveValue(draft);
      await expect(detail).toBeVisible();
      await expect.poll(() => page.locator('dialog:modal').count()).toBe(0);
      await page.setViewportSize({ width: 820, height: 1180 });
      await expect.poll(inModal).toBe(true);
      await expect(title).toHaveValue(draft);
      await page.keyboard.press('Escape');
      await expect(detail).toBeHidden();
      await expect(trigger).toBeFocused();
      await trigger.tap();
      await expect(title).toHaveValue(draft);
      await back.tap();
      await expect(detail).toBeHidden();
      await expect(trigger).toBeFocused();

      const opener = page.getByTestId('mobile-menu-open');
      const drawer = page.getByTestId('mobile-navigation');
      await opener.tap();
      await expect(drawer).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(drawer).toBeHidden();
      await expect(opener).toBeFocused();
      await opener.tap();
      await expect(drawer).toBeVisible();
      await page.setViewportSize({ width: 1440, height: 960 });
      await expect(drawer).toBeHidden();
      await expect(page.getByTestId('nav-projects')).toBeFocused();
    },
    { responsive: true },
  );
  await check(
    'keyboard dragging in a narrow window reveals its destination, announces cancellation, persists the move and shows active claim timing',
    async () => {
      await page.setViewportSize({ width: 540, height: 820 });
      await display('en', 'dark');
      await kanbanJump('open').tap();
      const handle = kanbanHandle(responsiveTask.id);
      const live = page.locator('.kanban-section [role="status"].sr-only');
      await handle.focus();
      await page.keyboard.press('Space');
      await expect(handle).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('ArrowRight');
      await expect(kanbanColumn('in_progress')).toHaveAttribute(
        'data-current',
        'true',
      );
      await expect.poll(() => kanbanColumnInView('in_progress')).toBe(true);
      await expect(live).toHaveText('Destination: In progress.');
      await expect(handle).toBeFocused();
      assert.equal(await page.evaluate(() => window.scrollX), 0);
      await page.keyboard.press('Escape');
      await expect(live).toHaveText('Drag cancelled.');
      await expect(handle).toBeFocused();
      await expect.poll(() => kanbanColumnInView('open')).toBe(true);
      assert.equal(
        (await freshExecution(responsiveTask.id)).version,
        responsiveTask.version,
      );
      const response = commandResponse(responsiveTask.id, 'claim');
      await page.keyboard.press('Space');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Space');
      const moved = await verifyKanbanWrite(await response, responsiveTask);
      assert.equal(moved.lifecycle, 'in_progress');
      assert.ok(moved.active_claim?.generation);
      await expect.poll(() => kanbanIds('in_progress')).toEqual([moved.id]);
      await expect.poll(() => kanbanColumnInView('in_progress')).toBe(true);
      // Relative claim timing on the board card: the ages are approximate
      // device-clock values and the exact instants live in a disclosure that
      // starts closed. Scoped to this card so no other claim can interfere.
      const card = kanbanCard(moved.id);
      await expect(card.getByTestId('task-claim-approximate')).toHaveText(
        'Approximate, based on the device clock',
      );
      await expect(card.getByTestId('task-claim-age')).toContainText(
        'Claim started',
      );
      await expect(card.getByTestId('task-progress-age')).toHaveText(
        'No saved progress yet',
      );
      const exactSummary = card.locator('details.task-claim-exact > summary');
      await expect(exactSummary).toBeVisible();
      await expect(card.getByTestId('task-claim-started')).not.toBeVisible();
      await exactSummary.focus();
      await page.keyboard.press('Enter');
      await expect(card.getByTestId('task-claim-started')).toBeVisible();
      // Derive the expected local text in the browser itself so Node and WebKit
      // ICU differences cannot create a false exact-text mismatch.
      const expectedStart = await page.evaluate(
        (instant) =>
          new Intl.DateTimeFormat('en', {
            dateStyle: 'medium',
            timeStyle: 'medium',
            timeZone: 'UTC',
          }).format(new Date(instant)),
        moved.active_claim.acquired_at,
      );
      await expect(card.getByTestId('task-claim-started')).toHaveText(
        `Started ${expectedStart} (UTC+00:00)`,
      );
      await expect(card.getByTestId('task-claim-timezone')).toHaveText(
        'Actual time zone: UTC',
      );
      await exactSummary.focus();
      await page.keyboard.press('Enter');
      await expect(card.getByTestId('task-claim-started')).not.toBeVisible();
      await noOverflow();
    },
    { responsive: true },
  );
  await check(
    'task-linked decisions stay inside the project page scope and navigate to the existing task detail',
    async () => {
      const decisionsUrl = `${fixture.origin}/#projects/${responsiveProject.id}/decisions`;
      const exactTitle = (title) =>
        new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
      await page.goto(decisionsUrl);
      // Create the only linked record through the real decision form so the
      // create envelope, link validation and proposal path are exercised.
      await page.getByTestId('decision-new').click();
      const form = page.getByTestId('decision-form');
      const proposedTitle = 'Scoped task-link fixture decision 1';
      await form.getByTestId('decision-title').fill(proposedTitle);
      await form
        .getByTestId('decision-body')
        .fill('Fixture decision for the task-linked projection.');
      await form.getByTestId('decision-link-input').fill('not-a-task');
      await form.getByRole('button', { name: 'Add task link' }).click();
      await expect(
        form.getByTestId('decision-link-tasks').locator('a'),
      ).toHaveCount(0);
      await expect(
        form.getByText('Please check the entered values.'),
      ).toBeVisible();
      await expect(
        page.locator(
          `a[href="#projects/${responsiveProject.id}/tasks/not-a-task"]`,
        ),
      ).toHaveCount(0);
      await form.getByTestId('decision-link-input').fill(responsiveAnchor.id);
      await form.getByRole('button', { name: 'Add task link' }).click();
      await expect(
        form.getByText('Please check the entered values.'),
      ).toHaveCount(0);
      await expect(
        form.getByTestId('decision-link-tasks').locator('a'),
      ).toHaveCount(1);
      await expect(
        form.getByTestId('decision-link-tasks').getByRole('link'),
      ).toHaveAttribute(
        'href',
        `#projects/${responsiveProject.id}/tasks/${responsiveAnchor.id}`,
      );
      const [proposal] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${responsiveProject.id}/decisions` &&
            response.request().method() === 'POST',
        ),
        form.getByRole('button', { name: 'Propose decision' }).click(),
      ]);
      assert.equal(proposal.status(), 201);
      await expect(form).toBeHidden();
      const card = () =>
        page
          .getByTestId('decision-detail')
          .filter({ hasText: exactTitle(proposedTitle) })
          .locator('..');
      await expect(card()).toHaveCount(1);
      await expect(
        page
          .getByTestId('decision-links')
          .filter({ hasText: responsiveAnchor.id })
          .getByRole('link'),
      ).toHaveAttribute(
        'href',
        `#projects/${responsiveProject.id}/tasks/${responsiveAnchor.id}`,
      );

      // The signed-in owner accepts the proposal through the UI control.
      await card().getByTestId('decision-accept').click();
      await form
        .getByTestId('decision-reason')
        .fill('Accepted by the project owner through the interface.');
      const [acceptance] = await Promise.all([
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname.endsWith('/accept') &&
            response.request().method() === 'POST',
        ),
        form.getByRole('button', { name: 'Accept' }).click(),
      ]);
      assert.equal(acceptance.status(), 200);
      await expect(form).toBeHidden();
      await expect(card().getByTestId('decision-notice')).toHaveText(
        'This decision is binding.',
      );

      // Seed ten newer records through the API. The browser-created record was
      // written first, so it stays the oldest and belongs after Load More.
      for (let index = 0; index < 10; index += 1) {
        await coreApi('POST', `/projects/${responsiveProject.id}/decisions`, {
          title: `Scoped task-link fixture decision ${index + 2}`,
          body: 'Fixture decision for the task-linked projection.',
        });
      }
      const stored = await coreApi(
        'GET',
        `/projects/${responsiveProject.id}/decisions?limit=100`,
      );
      const linked = stored.decisions.find(
        (item) => item.title === proposedTitle,
      );
      assert.ok(linked, 'the browser-created decision is stored');
      assert.equal(linked.links.length, 1);
      assert.equal(linked.links[0].task_id, responsiveAnchor.id);
      // Reload so the paginated first page is stable before asserting order.
      await page.reload();
      await expect
        .poll(() => page.locator('[data-testid="decision-detail"]').count())
        .toBe(10);
      // `filter({ hasText })` matches substrings, so "decision 1" would also
      // match "decision 10"/"decision 11". Anchor the pattern to the exact
      // title carried by the single linked record.
      await expect(
        page.getByTestId('decision-detail').filter({
          hasText: exactTitle(proposedTitle),
        }),
      ).toHaveCount(0);
      // The existing visible load-more control continues the same
      // project-scoped page.
      await page.locator('.load-more button').click();
      await expect
        .poll(() => page.locator('[data-testid="decision-detail"]').count())
        .toBe(11);
      await expect(
        page.getByTestId('decision-detail').filter({
          hasText: exactTitle(proposedTitle),
        }),
      ).toHaveCount(1);
      const link = page
        .getByTestId('decision-links')
        .filter({ hasText: responsiveAnchor.id })
        .getByRole('link');
      await expect(link).toHaveAttribute(
        'href',
        `#projects/${responsiveProject.id}/tasks/${responsiveAnchor.id}`,
      );
      await link.click();
      await expect
        .poll(() => page.evaluate(() => window.location.hash))
        .toBe(`#projects/${responsiveProject.id}/tasks/${responsiveAnchor.id}`);
      await expect(page.getByTestId('task-detail-dialog')).toBeVisible();
      await expect(
        page
          .getByTestId('task-decision-title')
          .filter({ hasText: exactTitle(proposedTitle) }),
      ).toHaveCount(1);
      await noOverflow();
      // Isolate the case: restore the narrow Kanban board the downstream touch
      // case depends on.
      await openKanban(responsiveProject.id, page);
    },
    { responsive: true },
  );
  await check(
    'WP08 task evidence shows provenance, keeps a contributor read-only and lets the owner verify another submission',
    async () => {
      const narrow = { width: 390, height: 844 };
      const contributorContext = await newContext({
        locale: 'en-US',
        colorScheme: 'light',
        viewport: narrow,
      });
      try {
        await display('en', 'light');
        await page.setViewportSize(narrow);
        const evidenceProject = await coreApi('POST', '/projects', {
          name: 'WP08 evidence verification',
        });
        const evidenceTask = await coreApi('POST', '/tasks', {
          project_id: evidenceProject.id,
          title: 'WP08 evidence task',
        });
        const reference = await coreApi(
          'POST',
          `/tasks/${evidenceTask.id}/references`,
          {
            kind: 'document_url',
            url: 'https://example.test/evidence/spec',
            progress_id: null,
            title: '',
            label: 'Evidence specification',
            source: 'user',
            revision: null,
            commit: null,
            version: null,
          },
          evidenceTask.version,
        );
        // A distinct real human contributor through the ordinary invitation
        // flow, with the project role granted over the ordinary member route.
        const invitePassword = globalThis.crypto.randomUUID();
        redactions.add(invitePassword);
        const issued = await coreApi('POST', '/users/invitations', {
          login: `wp08.${globalThis.crypto.randomUUID().slice(0, 8)}`,
          display_name: 'WP08 Contributor',
        });
        const inviteLogin = issued.invitation.login;
        let contributorCsrf = null;
        const contributorApi = async (method, path, body) => {
          const headers = { origin: fixture.origin };
          if (method !== 'GET') {
            if (contributorCsrf === null) {
              const csrf = await contributorContext.request.get(
                `${fixture.origin}/api/v1/auth/csrf`,
              );
              assert.equal(csrf.status(), 200);
              contributorCsrf = (await csrf.json()).csrf_token;
              redactions.add(contributorCsrf);
            }
            headers['x-csrf-token'] = contributorCsrf;
            headers['idempotency-key'] = globalThis.crypto.randomUUID();
          }
          const response = await contributorContext.request.fetch(
            `${fixture.origin}/api/v1${path}`,
            { method, headers, ...(body === undefined ? {} : { data: body }) },
          );
          return { status: response.status(), value: await response.json() };
        };
        const accepted = await contributorApi('POST', '/auth/accept-invite', {
          token: issued.invite_token,
          password: invitePassword,
          display_name: 'WP08 Contributor',
        });
        assert.equal(accepted.status, 201);
        const contributorId = accepted.value.principal.id;
        // Acceptance rotates the cookie context, so the login write needs the
        // ordinary fresh CSRF token exactly like the decisions fixture.
        contributorCsrf = null;
        const signedIn = await contributorApi('POST', '/auth/login', {
          login: inviteLogin,
          password: invitePassword,
        });
        assert.equal(signedIn.status, 200);
        // Login rotates the session cookie again: the token cached for the
        // anonymous login write is stale, so the next contributor write must
        // re-fetch CSRF under the authenticated session.
        contributorCsrf = null;
        const granted = await coreApi(
          'PUT',
          `/projects/${evidenceProject.id}/members/${contributorId}`,
          { role: 'contributor' },
        );
        assert.equal(granted.role, 'contributor');
        // A status assertion with a redacted failure context, so a rejected
        // contributor write names the status and error code without leaking the
        // body.
        const expectStatus = (response, expected, label) =>
          assert.equal(
            response.status,
            expected,
            `${label}: expected ${expected}, got ${response.status} (${scrub(
              response.value?.error?.code ?? 'no error code',
            )})`,
          );
        // The contributor reports a result and links a scoped evidence report to
        // that exact immutable submission, so the owner can verify it.
        const submission = await contributorApi(
          'POST',
          `/tasks/${evidenceTask.id}/submissions`,
          { result: 'The evidence panel is wired' },
        );
        expectStatus(submission, 201, 'contributor submission');
        const report = await contributorApi(
          'POST',
          `/tasks/${evidenceTask.id}/evidence`,
          {
            artifact_id: reference.id,
            submission_id: submission.value.id,
            verdict: 'satisfied',
          },
        );
        expectStatus(report, 201, 'contributor report');
        assert.equal(report.value.provenance, 'self_report');
        assert.equal(report.value.restored, false);
        assert.equal(report.value.submission_id, submission.value.id);
        assert.equal(report.value.criterion_ref, 'acceptance_criteria');
        assert.equal(report.value.verdict, 'satisfied');
        // The contributor reads provenance but is never offered verification.
        const contributorPage = await contributorContext.newPage();
        await contributorPage.goto(
          `${fixture.origin}/#projects/${evidenceProject.id}/tasks/${evidenceTask.id}`,
        );
        await contributorPage.getByTestId('locale-select').selectOption('en');
        await expect(contributorPage.locator('html')).toHaveAttribute(
          'lang',
          'en',
        );
        await contributorPage.getByTestId('task-evidence-open').click();
        const contributorReport = contributorPage.locator(
          `[data-testid="task-evidence-item"][data-provenance="self_report"][data-submission-id="${submission.value.id}"]`,
        );
        await expect(contributorReport).toHaveCount(1);
        await expect(contributorReport).toContainText('Self-reported');
        await expect(
          contributorPage.getByTestId('task-evidence-verify'),
        ).toHaveCount(0);
        await contributorPage.close();
        // Attestation is not a lifecycle event: capture the task before any of
        // it so the version/lifecycle/claim assertions stay honest.
        const before = await coreApi('GET', `/tasks/${evidenceTask.id}`);
        assert.equal(before.lifecycle, 'open');
        assert.equal(before.active_claim, null);
        assert.equal(before.completion, null);
        // The owner verifies that exact other submission through the real POST.
        await navigate(
          `#projects/${evidenceProject.id}/tasks/${evidenceTask.id}`,
        );
        await page.getByTestId('task-evidence-open').click();
        const contributorRow = page.locator(
          `[data-testid="task-evidence-item"][data-provenance="self_report"][data-submission-id="${submission.value.id}"]`,
        );
        await expect(contributorRow).toHaveCount(1);
        const verifyButton = contributorRow.getByTestId('task-evidence-verify');
        await expect(verifyButton).toHaveCount(1);
        await expect(verifyButton).toHaveAttribute(
          'data-submission-id',
          submission.value.id,
        );
        await verifyButton.click();
        await expect(page.getByTestId('task-evidence-notice')).toHaveText(
          'Submission verified.',
        );
        // Reloaded provenance keeps the historical attestation.
        await page.reload();
        await expect(page.getByTestId('protected-shell')).toBeVisible();
        await page.getByTestId('task-evidence-open').click();
        await expect(
          page
            .getByTestId('task-evidence-item')
            .filter({ hasText: 'Independently verified' }),
        ).toHaveCount(1);
        // The owner's own genuinely linked report is visible but never offers
        // self verification.
        const ownerSubmission = await coreApi(
          'POST',
          `/tasks/${evidenceTask.id}/submissions`,
          { result: 'Owner note' },
        );
        const ownerReport = await coreApi(
          'POST',
          `/tasks/${evidenceTask.id}/evidence`,
          {
            artifact_id: reference.id,
            submission_id: ownerSubmission.id,
            verdict: 'satisfied',
          },
        );
        assert.equal(ownerReport.submission_id, ownerSubmission.id);
        await page.reload();
        await expect(page.getByTestId('protected-shell')).toBeVisible();
        await page.getByTestId('task-evidence-open').click();
        const ownerRow = page.locator(
          `[data-testid="task-evidence-item"][data-submission-id="${ownerSubmission.id}"]`,
        );
        await expect(ownerRow).toHaveCount(1);
        await expect(ownerRow.getByTestId('task-evidence-verify')).toHaveCount(
          0,
        );
        // Verification did not advance the task.
        const afterAttestation = await coreApi(
          'GET',
          `/tasks/${evidenceTask.id}`,
        );
        assert.equal(afterAttestation.version, before.version);
        assert.equal(afterAttestation.lifecycle, 'open');
        assert.equal(afterAttestation.active_claim, null);
        assert.equal(afterAttestation.completion, null);
        // Ordinary direct Done still creates exactly one completion.
        await page.getByTestId('task-result').fill('Done after evidence');
        const completed = await executionClick(
          evidenceTask.id,
          'complete',
          'task-done',
        );
        assert.deepEqual(completed.intent.body, {
          mode: 'quick',
          result: 'Done after evidence',
        });
        assert.equal(completed.value.version, before.version + 1);
        assert.equal(completed.value.lifecycle, 'done');
        assert.equal(completed.value.active_claim, null);
        await expect(page.getByTestId('task-completion-result')).toHaveText(
          'Done after evidence',
        );
        const saved = await coreApi('GET', `/tasks/${evidenceTask.id}`);
        assert.equal(saved.lifecycle, 'done');
        assert.equal(saved.completion.result, 'Done after evidence');
        // Read-only durability evidence: exactly one real completion and no
        // lingering claim for the completed task.
        const durable = executionSnapshot(evidenceTask.id, evidenceProject.id);
        assert.equal(durable.completions.length, 1);
        assert.equal(durable.completions[0].result, 'Done after evidence');
        assert.equal(durable.claims.length, 1);
        assert.equal(durable.claims[0].state, 'completed');
        assert.equal(
          durable.audit.filter((entry) => entry.event === 'task_completed')
            .length,
          1,
        );
        await noOverflow();
      } finally {
        await contributorContext.close();
        // Restore the narrow Kanban board the downstream touch case depends on.
        await display('de', 'dark');
        await page.setViewportSize({ width: 540, height: 820 });
        await openKanban(responsiveProject.id, page);
      }
    },
    { responsive: true },
  );
  if (browserType === chromium)
    await check(
      'Chromium touch hold and drag works in the narrow Kanban layout',
      async () => {
        await kanbanJump('open').tap();
        await expect
          .poll(() => kanbanIds('open'))
          .toEqual([responsiveAnchor.id, responsiveTouch.id]);
        const response = commandResponse(responsiveTouch.id, 'move');
        await touchDrag(
          context,
          page,
          kanbanHandle(responsiveTouch.id),
          page.getByTestId(`kanban-drop-before-${responsiveAnchor.id}`),
        );
        await verifyKanbanWrite(await response, responsiveTouch);
        await expect
          .poll(() => kanbanIds('open'))
          .toEqual([responsiveTouch.id, responsiveAnchor.id]);
        await noOverflow();
      },
      { responsive: true },
    );
  await check(
    'WP09 task review binds the UI to the server policy and lets a different human maintainer decide and rework it',
    async () => {
      const narrow = { width: 390, height: 844 };
      const reviewerContext = await newContext({
        locale: 'en-US',
        colorScheme: 'light',
        viewport: narrow,
      });
      try {
        await display('en', 'light');
        await page.setViewportSize(narrow);
        // Ordinary direct completion is unchanged: a fresh project without a
        // review policy still offers the normal result and Done controls.
        const directProject = await coreApi('POST', '/projects', {
          name: 'WP09 direct completion',
        });
        const directTask = await coreApi('POST', '/tasks', {
          project_id: directProject.id,
          title: 'WP09 direct task',
          acceptance_criteria: 'The direct path is unchanged',
        });
        await navigate(`#projects/${directProject.id}/tasks/${directTask.id}`);
        await expect(page.getByTestId('task-result')).toBeVisible();
        await expect(page.getByTestId('task-done')).toBeVisible();
        await expect(page.getByTestId('task-review')).toHaveCount(0);
        // The old path still completes in this engine: fill the ordinary
        // result, press Done and verify the persisted completion.
        await page.getByTestId('task-result').fill('Direct completion');
        const directDone = await executionClick(
          directTask.id,
          'complete',
          'task-done',
        );
        assert.deepEqual(directDone.intent.body, {
          mode: 'quick',
          result: 'Direct completion',
        });
        assert.equal(directDone.value.lifecycle, 'done');
        const directFinished = await coreApi('GET', `/tasks/${directTask.id}`);
        assert.equal(directFinished.completion.result, 'Direct completion');
        // The review project: the policy and a claimed task go through the
        // ordinary protected routes; the submission uses the displayed card.
        const reviewProject = await coreApi('POST', '/projects', {
          name: 'WP09 review workflow',
        });
        const reviewTask = await coreApi('POST', '/tasks', {
          project_id: reviewProject.id,
          title: 'WP09 review task',
          acceptance_criteria: 'The criterion must hold',
        });
        const policy = await coreApi(
          'PUT',
          `/projects/${reviewProject.id}/review-policy`,
          { mode: 'review' },
        );
        assert.equal(policy.mode, 'review');
        assert.equal(policy.revision_version, 1);
        const claimed = await coreApi(
          'POST',
          `/tasks/${reviewTask.id}/claim`,
          {},
          reviewTask.version,
        );
        const generation = claimed.active_claim?.generation;
        assert.equal(typeof generation, 'string');
        // The claim is pinned to the review policy, so the card replaces the
        // ordinary Done control and submits the claimed result.
        await navigate(`#projects/${reviewProject.id}/tasks/${reviewTask.id}`);
        await expect(page.getByTestId('task-review')).toBeVisible();
        await expect(page.getByTestId('task-done')).toHaveCount(0);
        await page.getByTestId('task-review-result').fill('First attempt');
        const submitResponse = page.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            response
              .url()
              .endsWith(`/api/v1/tasks/${reviewTask.id}/review/submit`),
        );
        await page.getByTestId('task-review-submit').click();
        assert.equal((await submitResponse).status(), 200);
        await expect(page.getByTestId('task-review-waiting')).toBeVisible();
        // The task-scoped read is the authoritative record: it carries the
        // immutable submitted result and criterion the reviewer must decide on.
        const pendingView = await coreApi(
          'GET',
          `/tasks/${reviewTask.id}/review/status`,
        );
        assert.equal(pendingView.status, 'pending');
        assert.equal(pendingView.request.result, 'First attempt');
        assert.equal(
          pendingView.request.criterion_text,
          'The criterion must hold',
        );
        assert.equal(pendingView.eligibility.binding, 'review');
        assert.equal(pendingView.eligibility.can_submit, false);
        assert.equal(pendingView.eligibility.can_decide, false);
        // The submitter never gets the decision control.
        await expect(page.getByTestId('task-review-decision')).toHaveCount(0);
        // A distinct real human maintainer through the ordinary invitation
        // flow, with the project role granted over the ordinary member route.
        const invitePassword = globalThis.crypto.randomUUID();
        redactions.add(invitePassword);
        const issued = await coreApi('POST', '/users/invitations', {
          login: `wp09.${globalThis.crypto.randomUUID().slice(0, 8)}`,
          display_name: 'WP09 Reviewer',
        });
        const inviteLogin = issued.invitation.login;
        let reviewerCsrf = null;
        const reviewerApi = async (method, path, body) => {
          const headers = { origin: fixture.origin };
          if (method !== 'GET') {
            if (reviewerCsrf === null) {
              const csrf = await reviewerContext.request.get(
                `${fixture.origin}/api/v1/auth/csrf`,
              );
              assert.equal(csrf.status(), 200);
              reviewerCsrf = (await csrf.json()).csrf_token;
              redactions.add(reviewerCsrf);
            }
            headers['x-csrf-token'] = reviewerCsrf;
            headers['idempotency-key'] = globalThis.crypto.randomUUID();
          }
          const response = await reviewerContext.request.fetch(
            `${fixture.origin}/api/v1${path}`,
            { method, headers, ...(body === undefined ? {} : { data: body }) },
          );
          return { status: response.status(), value: await response.json() };
        };
        const accepted = await reviewerApi('POST', '/auth/accept-invite', {
          token: issued.invite_token,
          password: invitePassword,
          display_name: 'WP09 Reviewer',
        });
        assert.equal(accepted.status, 201);
        const reviewerId = accepted.value.principal.id;
        // Acceptance rotates the cookie context, so the login write needs a
        // fresh CSRF token exactly like the decisions fixture.
        reviewerCsrf = null;
        const signedIn = await reviewerApi('POST', '/auth/login', {
          login: inviteLogin,
          password: invitePassword,
        });
        assert.equal(signedIn.status, 200);
        // Login rotates the session cookie again: the next reviewer write
        // must re-fetch CSRF under the authenticated session.
        reviewerCsrf = null;
        const granted = await coreApi(
          'PUT',
          `/projects/${reviewProject.id}/members/${reviewerId}`,
          { role: 'maintainer' },
        );
        assert.equal(granted.role, 'maintainer');
        assert.notEqual(pendingView.request.requested_by_id, reviewerId);
        // The reviewer reaches the exact task route from the real Home queue.
        const reviewerPage = await reviewerContext.newPage();
        await reviewerPage.goto(`${fixture.origin}/#home`);
        await reviewerPage.getByTestId('locale-select').selectOption('en');
        await expect(reviewerPage.locator('html')).toHaveAttribute(
          'lang',
          'en',
        );
        const queueItem = reviewerPage.getByTestId(
          `home-review-${pendingView.request.id}`,
        );
        await expect(queueItem).toBeVisible();
        await queueItem.click();
        // Home opens the selected task in its canonical detail view, so the
        // real hash is the project route rather than a task-specific one.
        await expect(reviewerPage).toHaveURL(
          new RegExp(`#projects/${reviewProject.id}$`),
        );
        await expect(reviewerPage.locator('h2.task-detail-title')).toHaveText(
          reviewTask.title,
        );
        await expect(
          reviewerPage.getByTestId('task-review-decision'),
        ).toBeVisible();
        await expect(
          reviewerPage.getByTestId('task-review-criterion'),
        ).toHaveText('The criterion must hold');
        await expect(
          reviewerPage
            .getByTestId('task-review-result-text')
            .filter({ hasText: 'First attempt' }),
        ).toHaveCount(1);
        // A blank reason never enables the change request.
        await expect(
          reviewerPage.getByTestId('task-review-changes'),
        ).toBeDisabled();
        await reviewerPage
          .getByTestId('task-review-reason')
          .fill('The criterion needs the second half.');
        const changeResponse = reviewerPage.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            response
              .url()
              .endsWith(`/api/v1/tasks/${reviewTask.id}/review/changes`),
        );
        await reviewerPage.getByTestId('task-review-changes').click();
        assert.equal((await changeResponse).status(), 200);
        await expect(reviewerPage.getByTestId('task-review-notice')).toHaveText(
          'Decision saved.',
        );
        // Rework: the task is open again with the recorded reason and history.
        const rework = await coreApi('GET', `/tasks/${reviewTask.id}`);
        assert.equal(rework.lifecycle, 'open');
        assert.equal(rework.active_claim, null);
        const reworkHistory = await coreApi(
          'GET',
          `/tasks/${reviewTask.id}/review/history`,
        );
        assert.equal(reworkHistory.items[0].status, 'changes_requested');
        assert.equal(
          reworkHistory.items[0].decision.reason,
          'The criterion needs the second half.',
        );
        // The submitter answers the rework through the ordinary transport.
        const resubmitted = await coreApi(
          'POST',
          `/tasks/${rework.id}/review/submit`,
          { mode: 'quick', result: 'Second attempt' },
          rework.version,
        );
        assert.equal(resubmitted.status, 'pending');
        assert.equal(resubmitted.decision, null);
        // A reload would drop the in-memory selected task, so the reviewer
        // returns Home and re-enters the resubmitted request from the queue.
        await reviewerPage.goto(`${fixture.origin}/#home`);
        const resubmittedItem = reviewerPage.getByTestId(
          `home-review-${resubmitted.request.id}`,
        );
        await expect(resubmittedItem).toBeVisible();
        await resubmittedItem.click();
        await expect(reviewerPage).toHaveURL(
          new RegExp(`#projects/${reviewProject.id}$`),
        );
        await expect(reviewerPage.locator('h2.task-detail-title')).toHaveText(
          reviewTask.title,
        );
        await expect(
          reviewerPage
            .getByTestId('task-review-result-text')
            .filter({ hasText: 'Second attempt' }),
        ).toHaveCount(1);
        await reviewerPage
          .getByTestId('task-review-reason')
          .fill('Both halves hold.');
        const acceptResponse = reviewerPage.waitForResponse(
          (response) =>
            response.request().method() === 'POST' &&
            response
              .url()
              .endsWith(`/api/v1/tasks/${reviewTask.id}/review/accept`),
        );
        await reviewerPage.getByTestId('task-review-accept').click();
        assert.equal((await acceptResponse).status(), 200);
        const finished = await coreApi('GET', `/tasks/${reviewTask.id}`);
        assert.equal(finished.lifecycle, 'done');
        assert.equal(finished.active_claim, null);
        assert.equal(finished.completion.result, 'Second attempt');
        const decided = await coreApi(
          'GET',
          `/tasks/${reviewTask.id}/review/history`,
        );
        assert.deepEqual(
          decided.items.map((item) => item.status),
          ['accepted', 'changes_requested'],
        );
        assert.equal(decided.items[0].decision.reason, 'Both halves hold.');
        // The decided request leaves the reviewer queue.
        await reviewerPage.goto(`${fixture.origin}/#home`);
        await expect(reviewerPage.getByTestId('home-reviews')).toHaveCount(0);
        await reviewerPage.close();
        // The owner's own task view now shows the recorded history read-only
        // and the completion result, with no decision control.
        await page.reload();
        await expect(page.getByTestId('protected-shell')).toBeVisible();
        await expect(page.getByTestId('task-completion-result')).toHaveText(
          'Second attempt',
        );
        await expect(page.getByTestId('task-review-history-item')).toHaveCount(
          2,
        );
        await expect(page.getByTestId('task-review-decision')).toHaveCount(0);
        await noOverflow();
      } finally {
        await reviewerContext.close();
        // Restore the narrow Kanban board the downstream touch case depends on.
        await display('de', 'dark');
        await page.setViewportSize({ width: 540, height: 820 });
        await openKanban(responsiveProject.id, page);
      }
    },
    { responsive: true },
  );
  await check(
    'P4.4 project view, collapse state and ordering survive a fresh sign-in and stay project-scoped',
    async () => {
      await page.setViewportSize({ width: 1440, height: 960 });
      await display('en', 'light');
      const target = await coreApi('POST', '/projects', {
        name: 'P4.4 persisted project view',
      });
      const other = await coreApi('POST', '/projects', {
        name: 'P4.4 separate project',
      });
      const parent = await coreApi('POST', '/tasks', {
        project_id: target.id,
        title: 'P4.4 persistent parent',
      });
      const child = await coreApi('POST', '/tasks', {
        project_id: target.id,
        parent_id: parent.id,
        parent_version: parent.version,
        title: 'P4.4 persistent child',
      });
      const endpoint = `/projects/${target.id}/view-preferences`;
      await navigate(`#projects/${target.id}`);
      const panel = page.getByTestId(`task-expand-${parent.id}`);
      await expect(panel).toHaveAttribute('aria-expanded', 'false');
      await panel.click();
      await expect(page.getByTestId(`task-row-${child.id}`)).toBeVisible();
      await page.getByTestId('task-list-mode').selectOption('flat');
      await page.getByTestId('task-surface').selectOption('board');
      await page.getByTestId('kanban-sort').selectOption('priority');
      await expect
        .poll(async () => {
          const { version, ...values } = (await coreApi('GET', endpoint))
            .preferences;
          assert.ok(version >= 0);
          return values;
        })
        .toEqual({
          surface: 'board',
          list_mode: 'flat',
          board_order: 'priority',
          expanded_task_ids: [parent.id],
        });

      const restored = await newContext({
        viewport: { width: 1440, height: 960 },
      });
      const fresh = await restored.newPage();
      observe(fresh);
      try {
        await fresh.goto(`${fixture.origin}/#projects/${target.id}`);
        await signIn(fresh);
        await expect(fresh.getByTestId('task-surface')).toHaveValue('board');
        await expect(fresh.getByTestId('kanban-sort')).toHaveValue('priority');
        await expect(
          fresh.getByTestId(`kanban-card-${child.id}`),
        ).toBeVisible();
        await fresh.getByTestId('task-surface').selectOption('list');
        await expect(fresh.getByTestId('task-list-mode')).toHaveValue('flat');
        await fresh.getByTestId('task-list-mode').selectOption('tree');
        await expect(
          fresh.getByTestId(`task-expand-${parent.id}`),
        ).toHaveAttribute('aria-expanded', 'true');
        await expect(fresh.getByTestId(`task-row-${child.id}`)).toBeVisible();
        await expect
          .poll(
            async () => (await coreApi('GET', endpoint)).preferences.list_mode,
          )
          .toBe('tree');
        await fresh.evaluate((hash) => {
          window.location.hash = hash;
        }, `projects/${other.id}`);
        await expect(fresh.getByTestId('task-surface')).toHaveValue('list');
        assert.equal(
          (await coreApi('GET', `/projects/${other.id}/view-preferences`))
            .preferences.version,
          0,
        );
      } finally {
        await restored.close();
      }
    },
  );

  await check(
    'P4.4 stale preferences can merge only the local change or adopt saved values',
    async () => {
      const target = await coreApi('POST', '/projects', {
        name: 'P4.4 concurrent view preference',
      });
      const task = await coreApi('POST', '/tasks', {
        project_id: target.id,
        title: 'P4.4 locale-independent draft',
      });
      const projectHash = `#projects/${target.id}`;
      const endpoint = `/projects/${target.id}/view-preferences`;
      await navigate(projectHash);
      await expect(page.getByTestId('task-surface')).toHaveValue('list');
      const saved = (
        await coreApi('PATCH', endpoint, { board_order: 'priority' }, 0)
      ).preferences;
      const conflict = page.getByTestId('project-view-preferences-conflict');
      await page.getByTestId('task-surface').selectOption('board');
      await expect(conflict).toBeVisible();
      assert.deepEqual((await coreApi('GET', endpoint)).preferences, saved);

      await display('fr', 'dark');
      await expect(conflict).toBeVisible();
      await scanCurrent('P4.4 view preference conflict');
      await page.getByTestId('project-view-preferences-retry').click();
      const merged = { ...saved, surface: 'board', version: saved.version + 1 };
      await expect
        .poll(async () => (await coreApi('GET', endpoint)).preferences)
        .toEqual(merged);
      await expect(conflict).toHaveCount(0);
      await expect(page.getByTestId('kanban-sort')).toHaveValue('priority');

      const newer = (
        await coreApi('PATCH', endpoint, { list_mode: 'flat' }, merged.version)
      ).preferences;
      await page.getByTestId('kanban-sort').selectOption('manual');
      await expect(conflict).toBeVisible();
      await page.getByTestId('project-view-preferences-use-saved').click();
      await expect(conflict).toHaveCount(0);
      await expect(page.getByTestId('kanban-sort')).toHaveValue('priority');
      assert.deepEqual((await coreApi('GET', endpoint)).preferences, newer);

      const preferenceRoute = `**/api/v1${endpoint}`;
      await page.route(preferenceRoute, async (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({ error: { code: 'service_unavailable' } }),
        });
      });
      try {
        await page.getByTestId('kanban-sort').selectOption('manual');
        await expect(
          page.getByTestId('project-view-preferences-error'),
        ).toBeVisible();
      } finally {
        await page.unroute(preferenceRoute);
      }
      const recovered = (
        await coreApi('PATCH', endpoint, { list_mode: 'tree' }, newer.version)
      ).preferences;
      await page.getByTestId('project-view-preferences-retry').click();
      await expect(conflict).toBeVisible();
      assert.deepEqual((await coreApi('GET', endpoint)).preferences, recovered);
      await page.getByTestId('project-view-preferences-use-saved').click();
      await expect(page.getByTestId('kanban-sort')).toHaveValue('priority');

      await page.getByTestId(`kanban-open-${task.id}`).click();
      await page
        .getByTestId('task-edit-title')
        .fill('P4.4 unsaved title across locale');
      await display('de', 'light');
      await expect(page.getByTestId('task-edit-title')).toHaveValue(
        'P4.4 unsaved title across locale',
      );
      assert.equal(new URL(page.url()).hash, projectHash);
      assert.equal(
        (await coreApi('GET', `/tasks/${task.id}`)).title,
        task.title,
      );
      assert.deepEqual((await coreApi('GET', endpoint)).preferences, recovered);
    },
  );

  await check(
    'P4.4 a lost move response rolls back the preview and retries the exact committed intent',
    async () => {
      const target = await coreApi('POST', '/projects', {
        name: 'P4.4 board move retry',
      });
      const first = await coreApi('POST', '/tasks', {
        project_id: target.id,
        title: 'P4.4 first card',
        position: 100,
      });
      const second = await coreApi('POST', '/tasks', {
        project_id: target.id,
        title: 'P4.4 second card',
        position: 200,
      });
      await navigate(`#projects/${target.id}`);
      await page.getByTestId('task-surface').selectOption('board');
      await expect.poll(() => kanbanIds('open')).toEqual([first.id, second.id]);
      await expect
        .poll(
          async () =>
            (await coreApi('GET', `/projects/${target.id}/view-preferences`))
              .preferences.surface,
        )
        .toBe('board');
      const routePath = `**/api/v1/tasks/${second.id}/move`;
      const submissions = [];
      let committed;
      await page.route(routePath, async (route) => {
        const headers = route.request().headers();
        const result = await route.fetch();
        submissions.push({
          key: headers['idempotency-key'],
          version: headers['if-match'],
          body: route.request().postDataJSON(),
          replay: result.headers()['idempotency-replayed'],
        });
        if (submissions.length === 1) {
          assert.equal(result.status(), 200);
          committed = await result.json();
          await route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({ error: { code: 'service_unavailable' } }),
          });
        } else await route.fulfill({ response: result });
      });
      try {
        await kanbanAction(second, 'move-up');
        const retry = page.getByTestId('kanban-retry');
        await expect(retry).toBeVisible();
        await expect(page.getByTestId('kanban-error')).toBeVisible();
        await expect
          .poll(() => kanbanIds('open'))
          .toEqual([first.id, second.id]);
        assert.equal(committed.id, second.id);
        assert.equal(committed.version, second.version + 1);
        assert.equal(
          (await coreApi('GET', `/tasks/${second.id}`)).version,
          committed.version,
        );
        const replayResponse = page.waitForResponse(
          (response) =>
            response.url().endsWith(`/api/v1/tasks/${second.id}/move`) &&
            response.headers()['idempotency-replayed'] === 'true',
        );
        await retry.click();
        assert.equal((await replayResponse).status(), 200);
        await expect(retry).toHaveCount(0);
        await expect
          .poll(() => kanbanIds('open'))
          .toEqual([second.id, first.id]);
        assert.equal(submissions.length, 2);
        const [original, replayed] = submissions;
        assert.ok(original.key?.length);
        assert.equal(original.version, `"${second.version}"`);
        assert.equal(original.replay, 'false');
        assert.deepEqual(replayed, { ...original, replay: 'true' });
        assert.equal(
          (await coreApi('GET', `/tasks/${second.id}`)).version,
          committed.version,
        );
      } finally {
        await page.unroute(routePath);
      }
    },
  );
  await check(
    'P5.1 the inbox refreshes, opens protected question and assignment links, and changes read state only explicitly',
    async () => {
      const projectId = fixture.collaborationProjectId;
      const question = (
        await agentQuestion(`/projects/${projectId}/questions`, {
          addressee_id: fixture.ownerId,
          text: 'P5.1 protected question',
        })
      ).question;
      await navigate('#inbox');
      const inbox = page.getByTestId('workspace-inbox');
      const latest = () => coreApi('GET', '/notifications');
      const questionNotice = (await latest()).notifications.find(
        (item) => item.question_id === question.id,
      );
      assert.ok(questionNotice);
      const questionLink = page.getByTestId(
        `notification-link-${questionNotice.id}`,
      );
      await expect(questionLink).toBeVisible();
      await questionLink.click();
      await expect(page.getByTestId('question-detail')).toContainText(
        question.text,
      );
      assert.equal(
        (await latest()).notifications.find(
          (item) => item.id === questionNotice.id,
        ).read_at,
        null,
      );

      await navigate('#inbox');
      await expect(questionLink).toBeVisible();
      const task = await agentQuestion('/tasks', {
        project_id: projectId,
        assignee_id: fixture.ownerId,
        title: 'P5.1 protected assigned task',
      });
      const taskNotice = (await latest()).notifications.find(
        (item) => item.task_id === task.id,
      );
      assert.ok(taskNotice);
      const taskLink = page.getByTestId(`notification-link-${taskNotice.id}`);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(taskLink).toContainText(taskNotice.project_name);
      await taskLink.click();
      await expect(page.getByTestId('task-edit-title')).toHaveValue(task.title);
      assert.equal(
        (await latest()).notifications.find((item) => item.id === taskNotice.id)
          .read_at,
        null,
      );

      const freshContext = await newContext({
        viewport: { width: 390, height: 850 },
      });
      const freshPage = await freshContext.newPage();
      observe(freshPage);
      try {
        await freshPage.goto(
          `${fixture.origin}/#projects/${projectId}/tasks/${task.id}`,
        );
        await expect(freshPage.getByTestId('login-submit')).toBeVisible();
        await expect(freshPage.getByTestId('task-edit-title')).toHaveCount(0);
        await signIn(freshPage);
        await expect(freshPage.getByTestId('task-edit-title')).toHaveValue(
          task.title,
        );
      } finally {
        await freshContext.close();
      }

      await navigate('#inbox');
      await expect(inbox).toBeVisible();
      const unread = page.getByTestId('notifications-state');
      await unread.selectOption('unread');
      await expect(taskLink).toBeVisible();
      const mark = page.getByTestId(`notification-mark-read-${taskNotice.id}`);
      await mark.focus();
      await mark.press('Enter');
      await expect(taskLink).toHaveCount(0);
      await expect(unread).toBeFocused();
      await expect(questionLink).toBeVisible();
      assert.ok(
        (await latest()).notifications.find((item) => item.id === taskNotice.id)
          .read_at,
      );
      assert.equal(
        (await coreApi('GET', `/questions/${question.id}`)).state,
        'open',
      );
      await unread.selectOption('all');
      await expect(taskLink).toBeVisible();
      await expect(mark).toHaveCount(0);
      await display('fr', 'dark');
      await expect(inbox).toContainText('Boîte de réception');
      await scanCurrent('P5.1 human inbox');
    },
  );

  await check(
    'P5.1 notification preferences save independently and reload on a concurrent change',
    async () => {
      await settings();
      const email = page.getByTestId('notification-email-toggle');
      const telegram = page.getByTestId('notification-telegram-toggle');
      await expect(email).toHaveAttribute('aria-pressed', 'false');
      await expect(telegram).toHaveAttribute('aria-pressed', 'false');
      await email.click();
      await expect(email).toHaveAttribute('aria-pressed', 'true');
      await expect(telegram).toHaveAttribute('aria-pressed', 'false');

      const readPrefs = () => coreApi('GET', '/notification-preferences');
      const saved = (await readPrefs()).channels;
      assert.deepEqual(saved.email, {
        enabled: true,
        verified: false,
        version: 1,
      });
      assert.deepEqual(saved.telegram, {
        enabled: false,
        verified: false,
        version: 0,
      });
      const outside = await coreApi(
        'PATCH',
        '/notification-preferences/telegram',
        { enabled: true },
        0,
      );
      await telegram.click();
      await expect(
        page.getByTestId('notification-preferences-conflict'),
      ).toBeVisible();
      await expect(telegram).toHaveAttribute('aria-pressed', 'true');
      assert.deepEqual(
        (await readPrefs()).channels.telegram,
        outside.preference,
      );
      await email.click();
      await expect(email).toHaveAttribute('aria-pressed', 'false');
      await expect(telegram).toHaveAttribute('aria-pressed', 'true');
      await display('de', 'light');
      await expect(page.getByTestId('notification-preferences')).toContainText(
        'Benachrichtigungen',
      );
      await scanCurrent('P5.1 notification settings');
    },
  );
  await check(
    'P5.5 owner notification delivery ledger confirms retry through the server and keeps captured locale',
    async () => {
      if (!fixture.deliveryLedgerRequestPath)
        throw new Error(
          'Manual verification cannot exercise the automated delivery ledger.',
        );
      await requestDeliveryLedgerPhase('seed');
      // The preceding P5.1 check ends on Settings, so setting the same hash
      // again would keep the mounted ledger with its earlier empty response.
      // Enter from another route to mount a view that observes the seed.
      await navigate('#home');
      await settings();
      await display('en', 'light');
      const card = page.getByTestId('notification-deliveries');
      await expect(card).toBeVisible();
      await expect(card).toContainText('Notification deliveries');
      await expect(page.getByTestId('delivery-privacy-note')).toContainText(
        'destinations and credentials are never shown',
      );
      const rows = page.locator('[data-testid^="delivery-row-"]');
      await expect(rows).toHaveCount(4);
      await expect(
        page.getByTestId(`delivery-state-${deliveryLedger.failedEmail}`),
      ).toHaveText('Failed');
      await expect(
        page.getByTestId(`delivery-locale-${deliveryLedger.failedEmail}`),
      ).toHaveText('DE');
      await expect(
        page.getByTestId(`delivery-error-${deliveryLedger.failedEmail}`),
      ).toHaveText('transport_timeout');
      await expect(
        page.getByTestId(`delivery-state-${deliveryLedger.deadLetterTelegram}`),
      ).toHaveText('Dead letter');
      await expect(
        page.getByTestId(`delivery-state-${deliveryLedger.sentEmail}`),
      ).toHaveText('Sent');
      await expect(
        page.getByTestId(`delivery-retry-${deliveryLedger.sentEmail}`),
      ).toHaveCount(0);
      await expect(
        page.getByTestId(`delivery-retry-${deliveryLedger.pendingEmail}`),
      ).toHaveCount(0);

      const filter = page.getByTestId('delivery-filter');
      await filter.selectOption('failed');
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toHaveAttribute(
        'data-testid',
        `delivery-row-${deliveryLedger.failedEmail}`,
      );

      // A delayed failure response must not let a second click enqueue another retry.
      const retryPath = `**/api/v1/notification-deliveries/${deliveryLedger.failedEmail}/retry`;
      let retryRequests = 0;
      const delayedRetry = async (route) => {
        retryRequests += 1;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            error: {
              code: 'notification_binding_unavailable',
              message: 'fixture destination unavailable',
            },
          }),
        });
      };
      await page.route(retryPath, delayedRetry);
      const failedRetry = page.getByTestId(
        `delivery-retry-${deliveryLedger.failedEmail}`,
      );
      await failedRetry.click();
      await page.waitForTimeout(200);
      await expect(failedRetry).toBeDisabled();
      await expect(filter).toBeDisabled();
      await failedRetry.click({ timeout: 200 }).catch(() => undefined);
      assert.equal(retryRequests, 1, 'Only one retry request may be in flight');
      await expect(page.getByTestId('notification-deliveries')).toContainText(
        'This delivery destination is no longer available',
      );
      await expect(
        page.getByTestId(`delivery-state-${deliveryLedger.failedEmail}`),
      ).toHaveText('Failed');
      await expect(
        page.getByTestId(`delivery-error-${deliveryLedger.failedEmail}`),
      ).toHaveText('transport_timeout');
      await page.unroute(retryPath, delayedRetry);

      // Clear the error, reconnect the same binding offline, then retry again.
      await page.getByTestId('delivery-retry').click();
      await expect(failedRetry).toBeEnabled();
      await requestDeliveryLedgerPhase('verify-email');
      await failedRetry.click();
      await expect(page.getByTestId('delivery-queued')).toContainText(
        'Retry queued. The delivery will run again.',
      );
      // The successful retry makes the row pending, so it leaves the failed
      // filter while the live success notice stays visible.
      await expect(
        page.getByTestId(`delivery-row-${deliveryLedger.failedEmail}`),
      ).toHaveCount(0);
      await expect(page.getByTestId('delivery-empty')).toBeVisible();

      const ledger = await coreApi('GET', '/notification-deliveries');
      const retried = ledger.deliveries.find(
        (delivery) => delivery.id === deliveryLedger.failedEmail,
      );
      assert.ok(
        retried.state === 'pending' &&
          retried.locale === 'de' &&
          retried.template_version === 2 &&
          retried.attempts === 0 &&
          retried.last_error_code === null,
        'Server response preserves the captured locale and template revision',
      );
      assert.deepEqual(Object.keys(retried).sort(), [
        'attempts',
        'channel',
        'created_at',
        'id',
        'last_attempt_at',
        'last_error_code',
        'locale',
        'next_attempt_at',
        'notification_id',
        'sent_at',
        'state',
        'template_version',
      ]);

      recordApiRequest();
      const forbidden = await fetch(
        `${fixture.origin}/api/v1/notification-deliveries`,
        { headers: { authorization: `Bearer ${fixture.agentToken}` } },
      );
      assert.equal(
        forbidden.status,
        403,
        'Agent project access cannot read the owner delivery ledger',
      );
      recordApiRequest();
      // The page session cookie must not turn this into an authenticated read.
      const anonymous = await fetch(
        `${fixture.origin}/api/v1/notification-deliveries`,
        { credentials: 'omit' },
      );
      assert.equal(anonymous.status, 401);

      await display('de', 'light');
      await expect(card).toContainText('Benachrichtigungszustellungen');
      await expect(filter).toContainText('Ausstehend');
      await expect(page.getByTestId('delivery-empty')).toContainText(
        'Keine Benachrichtigungszustellungen für diesen Filter.',
      );
      await scanCurrent('P5.5 owner delivery ledger');
      await screenshot('p5.5-owner-delivery-ledger.png');
    },
  );
  await check(
    'owner selects a capability preset and keeps it dormant after a read downgrade',
    async () => {
      const agentId = fixture.assignedAgentId;
      const projectId = fixture.projectId;
      const previousLocale = await page.locator('html').getAttribute('lang');
      const previousTheme = await page
        .locator('html')
        .getAttribute('data-theme-preference');
      const preset = page.getByTestId(`grant-preset-${agentId}`);
      const save = page.getByTestId(`agent-grant-save-${agentId}`);
      const capability = (name) =>
        page.getByTestId(`grant-capability-${agentId}-${name}`);
      await settings();
      await display('en', undefined);
      // Expand the fixture agent; its stored grant loads through the new
      // owner-session read, never a client-side guess.
      await page.getByTestId(`agent-manage-${agentId}`).click();
      await expect(page.getByTestId(`agent-card-${agentId}`)).toBeVisible();
      await page.locator(`#grant-project-${agentId}`).selectOption(projectId);
      // The authoritative read has resolved: the stored write level is
      // displayed before any preset-only submission.
      const levelSelect = page.locator(`#grant-level-${agentId}`);
      await expect(preset).toBeEnabled();
      await expect(levelSelect).toHaveValue('write');
      // A preset-only edit keeps the stored write level and pull.
      await preset.selectOption('worker');
      await save.click();
      // Wait for the authoritative reread of the stored Worker grant before
      // checking capabilities or downgrading.
      await expect.poll(async () => capability('execute').count()).toBe(1);
      await expect(capability('read')).toBeVisible();
      await expect(capability('reference')).toBeVisible();
      await expect(capability('collaborate')).toBeVisible();
      await expect(capability('plan')).toHaveCount(0);
      await expect(levelSelect).toHaveValue('write');
      // The read downgrade keeps the stored preset but only leaves read live.
      await expect(preset).toHaveValue('worker');
      // The successful Worker save owns its preset, so this level-only edit
      // must omit preset and let the server preserve the stored choice.
      const downgrade = page.waitForRequest(
        (request) =>
          request.method() === 'PUT' &&
          request
            .url()
            .endsWith(`/api/v1/projects/${projectId}/grants/${agentId}`),
      );
      await levelSelect.selectOption('read');
      await save.click();
      assert.deepEqual(
        JSON.parse((await downgrade).postData() ?? '{}'),
        { level: 'read', pull_enabled: false },
        'a level-only edit must not re-send the saved preset',
      );
      await expect.poll(async () => capability('execute').count()).toBe(0);
      await expect(capability('read')).toBeVisible();
      await expect(
        page.getByText(
          'This grant is read-only, so the stored preset is dormant; only read is available until the level is raised.',
        ),
      ).toBeVisible();
      // The chosen preset survives the downgrade instead of resetting.
      await expect(preset).toHaveValue('worker');
      // Restore the fixture's actual seeded state: a write-level legacy grant
      // with pull disabled, so the shared fixture is unchanged.
      await preset.selectOption('legacy');
      await levelSelect.selectOption('write');
      await save.click();
      await expect(capability('maintain')).toBeVisible();
      await display(previousLocale, previousTheme);
    },
    { responsive: true },
  );
  await check(
    'WP10 work reminders respect opt-in and preserve the underlying task',
    async () => {
      const previousLocale = await page.locator('html').getAttribute('lang');
      const previousTheme = await page
        .locator('html')
        .getAttribute('data-theme-preference');
      try {
        await settings();
        await display('en', undefined);
        const toggle = page.getByTestId('reminder-due_tasks-toggle');
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        const prefs = await coreApi('GET', '/reminder-preferences');
        assert.deepEqual(prefs.reminders, {
          due_tasks: true,
          unanswered_questions: false,
          review_pending: false,
          stale_progress: false,
        });
        assert.equal(prefs.version, 1);
        const task = await executionTask('WP10 due reminder task', {
          assignee_id: fixture.ownerId,
          due_date: '2020-01-01',
        });
        const before = await freshExecution(task.id);
        assert.equal(before.lifecycle, 'open');
        const scheduled = scheduleDueReminder(
          task.id,
          fixture.executionProjectId,
        );
        assert.equal(scheduled.emitted, 1);
        await navigate('#inbox');
        await expect(page.getByTestId('workspace-inbox')).toBeVisible();
        const reminders = await coreApi(
          'GET',
          '/notifications?state=all&review=true&reminders=true',
        );
        const reminder = reminders.notifications.find(
          (item) => item.id === scheduled.notificationId,
        );
        assert.ok(reminder);
        assert.equal(reminder.event, 'task_due_reminder');
        assert.equal(reminder.task_id, task.id);
        const legacy = await coreApi('GET', '/notifications');
        assert.equal(
          legacy.notifications.some(
            (item) => item.id === scheduled.notificationId,
          ),
          false,
        );
        const link = page.getByTestId(
          `notification-link-${scheduled.notificationId}`,
        );
        await expect(link).toBeVisible();
        await expect(link).toContainText('Automatic reminder');
        await expect(link).toContainText('Task');
        await display('de', undefined);
        await expect(link).toContainText('Automatische Erinnerung');
        await display('en', undefined);
        const mark = page.getByTestId(
          `notification-mark-read-${scheduled.notificationId}`,
        );
        await mark.click();
        await expect(mark).toHaveCount(0);
        const after = await freshExecution(task.id);
        assert.equal(after.version, before.version);
        assert.equal(after.lifecycle, before.lifecycle);
        assert.equal(after.due_date, before.due_date);
        const read = await coreApi(
          'GET',
          '/notifications?state=all&review=true&reminders=true',
        );
        assert.ok(
          read.notifications.find(
            (item) => item.id === scheduled.notificationId,
          ).read_at,
        );
        await scanCurrent('WP10 work reminders');
      } finally {
        await settings();
        const toggle = page.getByTestId('reminder-due_tasks-toggle');
        if ((await toggle.getAttribute('aria-pressed')) === 'true')
          await toggle.click();
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');
        await display(previousLocale, previousTheme);
      }
    },
    { responsive: true },
  );
  await check(
    'WP12 recurring series preview and pause preserve ordinary work',
    async () => {
      const previousLocale = await page.locator('html').getAttribute('lang');
      const previousTheme = await page
        .locator('html')
        .getAttribute('data-theme-preference');
      const previousViewport = page.viewportSize();
      const previousHash = await page.evaluate(() => window.location.hash);
      // The settings UI saves a complete draft, so a later write can persist a
      // transient locale/theme. Capture the durable profile before any change.
      const durablePreferences = await apiPreferences();
      let settingsWriteMayHaveRun = false;
      try {
        await settings();
        const previousTimezone = await page
          .getByTestId('timezone-input')
          .inputValue();
        // Save is disabled for an unchanged preference, so only write when the
        // series' zone really has to move.
        if (previousTimezone !== 'Europe/Berlin') {
          await page.getByTestId('timezone-input').fill('Europe/Berlin');
          settingsWriteMayHaveRun = true;
          await save();
        }
        await display('en', undefined);
        // The proposed first date follows the selected IANA preference, not the
        // physical browser zone: the same instant is another day in each.
        const zoneToday = () =>
          new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Europe/Berlin',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date());
        // Calendar arithmetic on a date-only value: an instant plus 24h can land
        // on the same or the next day when the zone crosses a DST change.
        const addDays = (value, days) => {
          const date = new Date(`${value}T00:00:00.000Z`);
          date.setUTCDate(date.getUTCDate() + days);
          return date.toISOString().slice(0, 10);
        };
        const longDate = (value) =>
          new Intl.DateTimeFormat('en', {
            dateStyle: 'long',
            timeZone: 'UTC',
          }).format(new Date(`${value}T00:00:00.000Z`));
        const project = await coreApi('POST', '/projects', {
          name: 'WP12 recurring series project',
        });
        const ordinary = await coreApi('POST', '/tasks', {
          project_id: project.id,
          title: 'Ordinary unrelated task',
        });
        const claimed = await coreApi(
          'POST',
          `/tasks/${ordinary.id}/claim`,
          {},
          ordinary.version,
        );
        const claimGeneration = claimed.active_claim?.generation;
        assert.equal(
          typeof claimGeneration,
          'string',
          'the ordinary fixture must hold a real claim generation',
        );
        assert.match(
          claimGeneration,
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          'the ordinary claim generation must be a UUID',
        );
        await navigate(`#projects/${project.id}/recurrence`);
        const tab = page.getByTestId('project-recurrence-open');
        await expect(tab).toBeVisible();
        await expect(tab).toHaveAttribute('aria-current', 'page');
        await expect(page.getByTestId('recurrence-empty')).toBeVisible();
        await page.getByTestId('recurrence-new').click();
        const form = page.getByTestId('recurrence-form');
        await expect(form).toBeVisible();
        await expect(page.getByTestId('recurrence-form-timezone')).toHaveValue(
          'Europe/Berlin',
        );
        // The proposal is today in the series' own zone, observed around the
        // creation action so a midnight crossing is not a false failure.
        const todayBefore = zoneToday();
        const proposed = await page
          .getByTestId('recurrence-form-start')
          .inputValue();
        const todayAfter = zoneToday();
        assert.ok(
          [todayBefore, todayAfter].includes(proposed),
          `the proposed first date must be today in the selected zone, got ${proposed}`,
        );
        const start = addDays(proposed, 1);
        await page
          .getByTestId('recurrence-form-title')
          .fill('WP12 future daily series');
        await page.getByTestId('recurrence-form-start').fill(start);
        const createdResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/recurrence-series` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('recurrence-form-submit').click();
        const created = await bounded(createdResponse);
        assert.equal(created.status(), 201);
        const series = await created.json();
        assert.equal(series.state, 'active');
        assert.equal(series.project_id, project.id);
        assert.match(created.headers().etag, /^"[1-9][0-9]*"$/);
        assert.equal(created.headers().etag, `"${series.version}"`);
        await expect(form).toHaveCount(0);
        await expect(page.getByTestId('recurrence-detail')).toBeVisible();
        await expect(page.getByTestId('recurrence-detail-title')).toHaveText(
          'WP12 future daily series',
        );
        await expect(page.getByTestId('recurrence-state')).toHaveText('Active');
        await expect(page.getByTestId('recurrence-next-date')).toHaveText(
          longDate(start),
        );
        // The list projection names the series by its authored title, so the
        // reader never has to open a detail to tell two series apart.
        await expect(
          page.getByTestId(`recurrence-item-${series.id}`),
        ).toHaveText('WP12 future daily series');
        const preview = page.getByTestId('recurrence-preview');
        await expect(preview).toBeVisible();
        const previewDates = preview.locator('li');
        await expect(previewDates.first()).toHaveText(longDate(start));
        await expect(previewDates).toHaveCount(10);
        await expect(previewDates.nth(1)).not.toHaveText(longDate(start));
        const persisted = await coreApi(
          'GET',
          `/projects/${project.id}/recurrence-series/${series.id}`,
        );
        assert.equal(persisted.series.state, 'active');
        assert.equal(persisted.series.next_local_date, start);
        assert.equal(
          persisted.revision.planned.title,
          'WP12 future daily series',
        );
        assert.equal(persisted.revision.cadence, 'daily');
        assert.equal(persisted.revision.timezone, 'Europe/Berlin');
        assert.equal(persisted.revision.start_local_date, start);
        // Pause from the keyboard, on a control sized for touch.
        const pause = page.getByTestId('recurrence-pause');
        await assertMinimumTarget(pause);
        const pauseResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/recurrence-series/${series.id}/pause` &&
            response.request().method() === 'POST',
        );
        await pause.focus();
        await expect(pause).toBeFocused();
        await page.keyboard.press('Enter');
        const pausedResponse = await bounded(pauseResponse);
        assert.equal(pausedResponse.status(), 200);
        const paused = await pausedResponse.json();
        assert.equal(paused.state, 'paused');
        assert.equal(paused.version, series.version + 1);
        assert.equal(pausedResponse.headers().etag, `"${paused.version}"`);
        await expect(page.getByTestId('recurrence-state')).toHaveText('Paused');
        await expect(page.getByTestId('recurrence-resume')).toBeVisible();
        await expect(page.getByTestId('recurrence-pause')).toHaveCount(0);
        const afterPause = await coreApi(
          'GET',
          `/projects/${project.id}/recurrence-series/${series.id}`,
        );
        assert.equal(afterPause.series.state, 'paused');
        assert.equal(afterPause.series.version, series.version + 1);

        // An owner can explicitly reauthorise their own paused series. The
        // command appends a new immutable revision, so the view must drop the
        // stale pairing and reload the authoritative detail at that revision;
        // reauthorising is not a resume and leaves the series paused.
        let seriesVersion = afterPause.series.version;
        const reauthorizePost = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/recurrence-series/${series.id}/reauthorize` &&
            response.request().method() === 'POST',
        );
        const reauthorizeReload = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/recurrence-series/${series.id}` &&
            response.request().method() === 'GET',
        );
        await page.getByTestId('recurrence-reauthorize').click();
        const reauthorizeResponse = await bounded(reauthorizePost);
        assert.equal(reauthorizeResponse.status(), 200);
        const reauthorizedSeries = await reauthorizeResponse.json();
        seriesVersion = reauthorizedSeries.version;
        assert.equal(seriesVersion, afterPause.series.version + 1);
        assert.equal(reauthorizedSeries.state, 'paused');
        assert.equal(reauthorizeResponse.headers().etag, `"${seriesVersion}"`);
        const reloadedResponse = await bounded(reauthorizeReload);
        assert.equal(reloadedResponse.status(), 200);
        const reloaded = await reloadedResponse.json();
        assert.equal(reloaded.series.version, seriesVersion);
        assert.equal(reloaded.series.state, 'paused');
        assert.equal(
          reloaded.revision.template_revision,
          afterPause.revision.template_revision + 1,
        );
        await expect(page.getByTestId('recurrence-version')).toHaveText(
          String(seriesVersion),
        );
        // The paused state and the distinct resume control survive the
        // reauthorisation; it never silently resumes the schedule.
        await expect(page.getByTestId('recurrence-state')).toHaveText('Paused');
        await expect(page.getByTestId('recurrence-resume')).toBeVisible();
        await expect(page.getByTestId('recurrence-reauthorize')).toBeVisible();
        await expect(page.getByTestId('recurrence-pause')).toHaveCount(0);

        // A late command response must never overwrite the detail the reader
        // has since selected. Hold the reauthorise response, switch to a second
        // series, then release and prove the selected detail cannot regress.
        const switched = await coreApi(
          'POST',
          `/projects/${project.id}/recurrence-series`,
          {
            cadence: 'daily',
            interval: 1,
            start_local_date: addDays(start, 1),
            timezone: 'Europe/Berlin',
            planned: { title: 'WP12 switched detail series' },
          },
        );
        assert.equal(switched.state, 'active');
        await page.reload({ waitUntil: 'domcontentloaded' });
        // The reload restores the persisted preference (German/light in this
        // run), so re-assert English before reading the translated state.
        await display('en', undefined);
        await expect(page.getByTestId('project-recurrence-open')).toBeVisible();
        await page.getByTestId(`recurrence-open-${series.id}`).click();
        await expect(page.getByTestId('recurrence-detail-title')).toHaveText(
          'WP12 future daily series',
        );
        let releaseReauthorize;
        let observeReauthorize;
        let countBDetailGet;
        let lateBDetailGets = 0;
        const reauthorizeGate = new Promise((resolve) => {
          releaseReauthorize = resolve;
        });
        const reauthorizeObserved = new Promise((resolve) => {
          observeReauthorize = resolve;
        });
        const reauthorizePattern = `**/api/v1/projects/${project.id}/recurrence-series/${series.id}/reauthorize`;
        const delayedHandler = async (route) => {
          if (route.request().method() !== 'POST') return route.continue();
          const response = await route.fetch();
          observeReauthorize();
          await reauthorizeGate;
          await route.fulfill({ response }).catch(() => {});
        };
        await page.route(reauthorizePattern, delayedHandler);
        try {
          const delayedResponse = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                `/api/v1/projects/${project.id}/recurrence-series/${series.id}/reauthorize` &&
              response.request().method() === 'POST',
          );
          await page.getByTestId('recurrence-reauthorize').click();
          await bounded(reauthorizeObserved);
          await page.getByTestId(`recurrence-open-${switched.id}`).click();
          await expect(page.getByTestId('recurrence-detail-title')).toHaveText(
            'WP12 switched detail series',
          );
          await expect(page.getByTestId('recurrence-version')).toHaveText(
            String(switched.version),
          );
          // Count any B detail reload the late A response might trigger. Start
          // after B is first rendered so the open reload is not counted, and
          // remove the listener in finally.
          countBDetailGet = (request) => {
            if (request.method() !== 'GET') return;
            if (
              new URL(request.url()).pathname ===
              `/api/v1/projects/${project.id}/recurrence-series/${switched.id}`
            ) {
              lateBDetailGets += 1;
            }
          };
          page.on('request', countBDetailGet);
          releaseReauthorize();
          const late = await bounded(delayedResponse);
          assert.equal(late.status(), 200);
          const lateSeries = await late.json();
          assert.equal(lateSeries.version, seriesVersion + 1);
          assert.equal(lateSeries.state, 'paused');
          // Let the page process the late response (two animation frames plus a
          // task), then prove the view issued no B detail reload for it: a
          // transient wrong reload would still render the right title.
          await page.evaluate(
            () =>
              new Promise((resolve) =>
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => setTimeout(resolve, 0)),
                ),
              ),
          );
          assert.equal(lateBDetailGets, 0);
          // The late response was applied but ignored by the view: the reader
          // still sees the series they switched to, not the stale one.
          await expect(page.getByTestId('recurrence-detail-title')).toHaveText(
            'WP12 switched detail series',
          );
          await expect(page.getByTestId('recurrence-version')).toHaveText(
            String(switched.version),
          );
          await expect(page.getByTestId('recurrence-state')).toHaveText(
            'Active',
          );
          const authoritative = await coreApi(
            'GET',
            `/projects/${project.id}/recurrence-series/${series.id}`,
          );
          assert.equal(authoritative.series.state, 'paused');
          assert.equal(authoritative.series.version, seriesVersion + 1);
        } finally {
          releaseReauthorize();
          if (countBDetailGet) page.off('request', countBDetailGet);
          await page.unroute(reauthorizePattern, delayedHandler);
        }
        // The ordinary task and its generation are untouched by the series work.
        const after = await freshExecution(ordinary.id);
        assert.equal(after.version, claimed.version);
        assert.equal(after.lifecycle, claimed.lifecycle);
        assert.equal(after.active_claim?.generation, claimGeneration);
        const role = await coreApi('GET', `/projects/${project.id}`);
        assert.equal(role.current_role, 'owner');
        await page.setViewportSize({ width: 390, height: 844 });
        await noOverflow();
        await scanCurrent('WP12 recurring series');
        await screenshot('recurring-series-paused-phone-en-dark.png');
      } finally {
        if (settingsWriteMayHaveRun) {
          // A settings write persists the whole draft, so restore the durable
          // locale, theme and timezone directly, then reload to resync the app.
          await apiChange({
            locale: durablePreferences.locale,
            theme: durablePreferences.theme,
            timezone: durablePreferences.timezone,
          });
          await page.reload({ waitUntil: 'domcontentloaded' });
        }
        await page.setViewportSize(
          previousViewport ?? { width: 1440, height: 960 },
        );
        if (previousHash !== '') await navigate(previousHash);
        await display(previousLocale, previousTheme);
      }
    },
    { responsive: true },
  );
  await check(
    'WP12 reusable templates capture preview and apply plans',
    async () => {
      const previousViewport = page.viewportSize() ?? {
        width: 1440,
        height: 960,
      };
      const previousHash = await page.evaluate(() => globalThis.location.hash);
      const previousLocale =
        (await page.locator('html').getAttribute('lang')) ?? 'en';
      const previousTheme =
        (await page.locator('html').getAttribute('data-theme')) ?? 'light';
      const durablePreferences = await apiPreferences();
      let settingsWriteMayHaveRun = false;
      try {
        // This case deliberately starts from a persisted German/light display
        // and performs a real reload before touching any fixture.
        await apiChange({ locale: 'de', theme: 'light' });
        await page.reload({ waitUntil: 'domcontentloaded' });
        await display('de', 'light');
        await page.setViewportSize({ width: 1440, height: 960 });
        const project = await coreApi('POST', '/projects', {
          name: 'WP12 template source project',
          description: 'Portable planning fixture',
          objective: 'Exercise inert reusable templates',
          working_rules: 'Keep runtime state out of templates',
        });
        const label = await coreApi('POST', `/projects/${project.id}/labels`, {
          name: 'Kern',
          color: 'blue',
          description: 'Recreated only for a project clone',
        });
        const outside = await coreApi('POST', '/projects', {
          name: 'WP12 template outside project',
        });
        const outsideTask = await coreApi('POST', '/tasks', {
          project_id: outside.id,
          title: 'Outside prerequisite',
        });
        const root = await coreApi('POST', '/tasks', {
          project_id: project.id,
          title: 'Planned root',
          description: 'Root description',
          priority: 'high',
          pull_enabled: true,
          due_date: '2027-01-15',
          position: 0,
          label_ids: [label.id],
        });
        const child = await coreApi('POST', '/tasks', {
          project_id: project.id,
          parent_id: root.id,
          parent_version: root.version,
          title: 'Planned child',
          position: 1,
        });
        const rootAfterChild = await coreApi('GET', `/tasks/${root.id}`);
        const dependent = await coreApi('POST', '/tasks', {
          project_id: project.id,
          parent_id: root.id,
          parent_version: rootAfterChild.version,
          title: 'Planned dependent',
          position: 2,
        });
        const linked = await coreApi(
          'POST',
          `/tasks/${dependent.id}/dependencies`,
          {
            prerequisite_task_id: child.id,
            prerequisite_version: child.version,
          },
          dependent.version,
        );
        await coreApi(
          'POST',
          `/tasks/${dependent.id}/dependencies`,
          {
            prerequisite_task_id: outsideTask.id,
            prerequisite_version: outsideTask.version,
          },
          linked.version,
        );
        const taskRoot = await coreApi('POST', '/tasks', {
          project_id: project.id,
          title: 'Task capture root',
          description: 'Selected subtree only',
          position: 3,
          label_ids: [label.id],
        });
        const taskChild = await coreApi('POST', '/tasks', {
          project_id: project.id,
          parent_id: taskRoot.id,
          parent_version: taskRoot.version,
          title: 'Task capture child',
          position: 0,
        });
        const taskRootAfterChild = await coreApi(
          'GET',
          `/tasks/${taskRoot.id}`,
        );
        const taskDependent = await coreApi('POST', '/tasks', {
          project_id: project.id,
          parent_id: taskRoot.id,
          parent_version: taskRootAfterChild.version,
          title: 'Task capture dependent',
          position: 1,
        });
        await coreApi(
          'POST',
          `/tasks/${taskDependent.id}/dependencies`,
          {
            prerequisite_task_id: taskChild.id,
            prerequisite_version: taskChild.version,
          },
          taskDependent.version,
        );

        await navigate(`#projects/${project.id}/templates`);
        const tab = page.getByTestId('project-templates-open');
        await expect(tab).toBeVisible();
        await expect(tab).toHaveAttribute('aria-current', 'page');
        await expect(tab).toHaveText('Wiederverwendbare Vorlagen');
        await expect(page.getByTestId('templates-empty')).toBeVisible();

        // Capture the ordinary project plan. No work may be created yet.
        await page.getByTestId('templates-capture-project').click();
        await page
          .getByTestId('template-capture-project-name')
          .fill('WP12 captured project plan');
        await page
          .getByTestId('template-capture-project-description')
          .fill('Plan only; no runtime state');
        const capturedResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/templates/capture-project` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('template-capture-project-submit').click();
        const captured = await bounded(capturedResponse);
        assert.equal(captured.status(), 201);
        assert.match(captured.headers().etag ?? '', /^"[1-9][0-9]*"$/);
        const projectTemplate = await captured.json();
        assert.equal(projectTemplate.kind, 'project');
        assert.equal(projectTemplate.state, 'active');
        const capturedTasks = await coreApi(
          'GET',
          `/tasks?project_id=${project.id}&sort=manual`,
        );
        assert.equal(capturedTasks.tasks.length, 6);
        await expect(page.getByTestId('template-preview')).toBeVisible();
        const hierarchy = page.getByTestId('template-preview-hierarchy');
        await expect(hierarchy).toContainText('Planned root');
        await expect(hierarchy).toContainText('Planned child');
        await expect(hierarchy).toContainText('muss vor');
        await expect(hierarchy).toContainText('abgeschlossen sein');
        await expect(hierarchy).toContainText('Externe Kanten');
        await expect(hierarchy).toContainText('Voraussetzung');
        await expect(hierarchy).toContainText('projektlokalen Labels neu');
        // The outside prerequisite title must stay redacted in the portable
        // preview; only the selected local node and direction are shown.
        await expect(hierarchy).not.toContainText('Outside prerequisite');
        await assertMinimumTarget(page.getByTestId('template-apply'));

        // Export downloads the standalone document, then import proves the
        // same portable shape can be brought back as a second inert template.
        const downloadPromise = page.waitForEvent('download');
        await page.getByTestId('template-export').click();
        const download = await bounded(downloadPromise);
        assert.match(
          download.suggestedFilename(),
          /^arkebraid-template-[0-9a-f-]+\.json$/i,
        );
        const downloadedPath = await download.path();
        assert.ok(downloadedPath);
        await page.getByTestId('templates-import-open').click();
        await page
          .getByTestId('template-import-file')
          .setInputFiles(downloadedPath);
        await expect(page.getByTestId('template-import-preview')).toBeVisible();
        const importedResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/templates/import` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('template-import-submit').click();
        const imported = await bounded(importedResponse);
        assert.equal(imported.status(), 201);
        const importedTemplate = await imported.json();
        assert.equal(importedTemplate.kind, 'project');
        assert.notEqual(importedTemplate.id, projectTemplate.id);

        // Applying a project template must never happen from simply previewing
        // or confirming-open; only the explicit confirm may create the clone.
        await page.getByTestId(`template-row-${projectTemplate.id}`).click();
        await expect(page.getByTestId('template-preview')).toBeVisible();
        const beforeApply = await coreApi(
          'GET',
          `/tasks?project_id=${project.id}&sort=manual`,
        );
        assert.equal(beforeApply.tasks.length, 6);
        await page.getByTestId('template-apply').click();
        await expect(page.getByTestId('template-apply-confirm')).toBeVisible();
        const stillBefore = await coreApi(
          'GET',
          `/tasks?project_id=${project.id}&sort=manual`,
        );
        assert.equal(stillBefore.tasks.length, 6);
        // Drop one committed apply response so the client cannot see it. The
        // retry must reuse the same idempotency key and return the same clone
        // IDs instead of creating a second graph.
        const applyPath = `/api/v1/projects/${project.id}/templates/${projectTemplate.id}/apply`;
        let firstClone = null;
        const applyKeys = [];
        const ambiguousApply = async (route) => {
          applyKeys.push(route.request().headers()['idempotency-key']);
          if (applyKeys.length > 1) return route.continue();
          const response = await route.fetch();
          if (response.ok()) firstClone = await response.json();
          return route.fulfill({
            status: 503,
            contentType: 'application/json',
            body: JSON.stringify({
              error: {
                code: 'service_unavailable',
                message: 'Deliberately hidden apply response',
              },
            }),
          });
        };
        await page.route(`**${applyPath}`, ambiguousApply);
        await page.getByTestId('template-apply-submit').click();
        await expect(page.getByTestId('templates-error')).toBeVisible();
        assert.equal(applyKeys.length, 1);
        assert.ok(firstClone);
        const cloneResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === applyPath &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('template-apply-submit').click();
        const cloned = await bounded(cloneResponse);
        await page.unroute(`**${applyPath}`, ambiguousApply);
        assert.equal(cloned.status(), 201);
        const clone = await cloned.json();
        assert.equal(applyKeys.length, 2);
        assert.equal(applyKeys[0], applyKeys[1]);
        assert.equal(clone.project_id, firstClone.project_id);
        assert.deepEqual(
          clone.tasks.map((task) => task.task_id),
          firstClone.tasks.map((task) => task.task_id),
        );
        assert.notEqual(clone.project_id, project.id);
        assert.equal(clone.tasks.length, 6);
        assert.equal(
          clone.warnings.filter((warning) => warning.kind === 'external_edge')
            .length,
          1,
        );
        await expect(page).toHaveURL(
          new RegExp(`#projects/${clone.project_id}$`),
        );
        await expect(page.locator('#page-title')).toHaveText(
          'WP12 template source project',
        );
        const cloneLabels = await coreApi(
          'GET',
          `/projects/${clone.project_id}/labels`,
        );
        assert.ok(cloneLabels.labels.some((item) => item.name === 'Kern'));
        const cloneTasks = await coreApi(
          'GET',
          `/tasks?project_id=${clone.project_id}&sort=manual`,
        );
        assert.equal(cloneTasks.tasks.length, 6);
        assert.deepEqual(
          cloneTasks.tasks
            .filter((task) => task.parent_id === null)
            .map((task) => task.title)
            .sort(),
          ['Planned root', 'Task capture root'].sort(),
        );
        assert.ok(
          cloneTasks.tasks.some(
            (task) => task.title === 'Planned child' && task.parent_id !== null,
          ),
        );
        // A real reload keeps the downstream destination and the durable
        // German/light display.
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(page.locator('#page-title')).toHaveText(
          'WP12 template source project',
        );
        assert.equal(await page.locator('html').getAttribute('lang'), 'de');
        assert.equal(
          await page.locator('html').getAttribute('data-theme'),
          'light',
        );

        // Capture the selected task subtree from TaskDetail, then apply it as a
        // task template into its own project.
        await navigate(`#projects/${project.id}/tasks/${taskRoot.id}`);
        await expect(page.getByTestId('task-template-capture')).toBeVisible();
        await page.getByTestId('task-template-capture').click();
        await page
          .getByTestId('task-template-capture-name')
          .fill('WP12 task capture');
        const taskTemplateResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/templates/capture-task` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('task-template-capture-submit').click();
        const taskTemplateCreated = await bounded(taskTemplateResponse);
        assert.equal(taskTemplateCreated.status(), 201);
        const taskTemplate = await taskTemplateCreated.json();
        assert.equal(taskTemplate.kind, 'task');
        await expect(
          page.getByTestId('task-template-capture-success'),
        ).toBeVisible();
        await navigate(`#projects/${project.id}/templates`);
        await page.getByTestId(`template-row-${taskTemplate.id}`).click();
        await expect(
          page.getByTestId('template-preview-hierarchy'),
        ).toContainText('Task capture child');
        await expect(
          page.getByTestId('template-preview-hierarchy'),
        ).toContainText('ordnet sie vorhandenen Labels');
        const taskApplyResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/templates/${taskTemplate.id}/apply` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('template-apply').click();
        await page.getByTestId('template-apply-submit').click();
        const taskApplied = await bounded(taskApplyResponse);
        assert.equal(taskApplied.status(), 201);
        const taskApply = await taskApplied.json();
        assert.equal(taskApply.project_id, project.id);
        assert.equal(taskApply.tasks.length, 3);
        assert.equal(taskApply.labels.length, 1);
        assert.equal(taskApply.labels[0].mapped, true);
        await expect(page.getByTestId('template-apply-result')).toBeVisible();
        const appliedTasks = await Promise.all(
          taskApply.tasks.map((task) =>
            coreApi('GET', `/tasks/${task.task_id}`),
          ),
        );
        for (const applied of appliedTasks) {
          assert.equal(applied.lifecycle, 'open');
          assert.equal(applied.assignee_id, null);
        }
        assert.equal(
          appliedTasks.filter((task) => task.parent_id === null).length,
          1,
        );
        const appliedDependents = appliedTasks.filter(
          (task) => task.title === 'Task capture dependent',
        );
        assert.equal(appliedDependents.length, 1);
        const dependency = await coreApi(
          'GET',
          `/tasks/${appliedDependents[0].id}/dependencies`,
        );
        assert.equal(dependency.items.length, 1);
        assert.equal(
          dependency.items[0].prerequisite_task_id,
          appliedTasks.find((task) => task.title === 'Task capture child').id,
        );

        // Metadata, archive and restore are explicit and versioned.
        await page.getByTestId('template-edit-open').click();
        await page
          .getByTestId('template-edit-name')
          .fill('WP12 renamed template');
        const editResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/templates/${taskTemplate.id}` &&
            response.request().method() === 'PATCH',
        );
        await page.getByTestId('template-edit-save').click();
        const edited = await bounded(editResponse);
        assert.equal(edited.status(), 200);
        await expect(
          page.getByTestId('template-preview').locator('h3'),
        ).toHaveText('WP12 renamed template');
        await page.getByTestId('template-archive').click();
        const archiveResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/templates/${taskTemplate.id}/archive` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('template-archive-submit').click();
        const archived = await bounded(archiveResponse);
        assert.equal(archived.status(), 200);
        await expect(page.getByTestId('template-restore')).toBeVisible();
        const restoreResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/templates/${taskTemplate.id}/archive` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('template-restore').click();
        await page.getByTestId('template-archive-submit').click();
        const restored = await bounded(restoreResponse);
        assert.equal(restored.status(), 200);

        // A concurrent metadata change makes the displayed version stale; the
        // archive confirmation must fail explicitly and must not archive.
        const staleVersion = (
          await coreApi(
            'GET',
            `/projects/${project.id}/templates/${taskTemplate.id}`,
          )
        ).version;
        await coreApi(
          'PATCH',
          `/projects/${project.id}/templates/${taskTemplate.id}`,
          { name: 'WP12 remote rename' },
          staleVersion,
        );
        await page.getByTestId('template-archive').click();
        const staleResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/templates/${taskTemplate.id}/archive` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('template-archive-submit').click();
        const stale = await bounded(staleResponse);
        assert.equal(stale.status(), 409);
        await expect(page.getByTestId('templates-error')).toBeVisible();
        const afterStale = await coreApi(
          'GET',
          `/projects/${project.id}/templates/${taskTemplate.id}`,
        );
        assert.equal(afterStale.state, 'active');
        assert.equal(afterStale.name, 'WP12 remote rename');

        await page.setViewportSize({ width: 390, height: 844 });
        await noOverflow();
        await assertMinimumTarget(page.getByTestId('project-templates-open'));
        await scanCurrent('WP12 reusable templates');
        await screenshot('wp12-templates-phone-de-light.png');
      } finally {
        if (settingsWriteMayHaveRun) {
          await apiChange({
            locale: durablePreferences.locale,
            theme: durablePreferences.theme,
            timezone: durablePreferences.timezone,
          });
          await page.reload({ waitUntil: 'domcontentloaded' });
        } else {
          await apiChange({
            locale: durablePreferences.locale,
            theme: durablePreferences.theme,
          });
          await page.reload({ waitUntil: 'domcontentloaded' });
        }
        await page.setViewportSize(previousViewport);
        if (previousHash !== '') await navigate(previousHash);
        await display(previousLocale, previousTheme);
      }
    },
    { responsive: true },
  );

  await check(
    'WP13 milestones group planning without changing task execution',
    async () => {
      const previousViewport = page.viewportSize() ?? {
        width: 1440,
        height: 960,
      };
      const previousHash = await page.evaluate(() => globalThis.location.hash);
      const previousLocale =
        (await page.locator('html').getAttribute('lang')) ?? 'en';
      const previousTheme =
        (await page.locator('html').getAttribute('data-theme')) ?? 'light';
      // An authored target is a day: format it in UTC so a zone change can
      // never move it to a neighbouring date.
      const longDate = (value) =>
        new Intl.DateTimeFormat('en', {
          dateStyle: 'long',
          timeZone: 'UTC',
        }).format(new Date(`${value}T00:00:00.000Z`));
      try {
        await display('en', undefined);
        await page.setViewportSize({ width: 1440, height: 960 });
        const project = await coreApi('POST', '/projects', {
          name: 'WP13 milestone planning project',
        });
        const open = await coreApi('POST', '/tasks', {
          project_id: project.id,
          title: 'WP13 open member',
        });
        const finished = await coreApi('POST', '/tasks', {
          project_id: project.id,
          title: 'WP13 done member',
        });
        const completion = await coreApi(
          'POST',
          `/tasks/${finished.id}/complete`,
          { mode: 'quick', result: 'WP13 fixture completion' },
          finished.version,
        );
        assert.equal(completion.lifecycle, 'done');

        // A real scoped hash makes the tab the current page.
        await navigate(`#projects/${project.id}/milestones`);
        await expect(
          page.getByTestId('project-milestones-open'),
        ).toHaveAttribute('aria-current', 'page');
        await expect(page.getByTestId('milestone-empty')).toBeVisible();

        // Create with an authored, nullable calendar-day target.
        await page.getByTestId('milestone-new').click();
        await page.getByTestId('milestone-name').fill('WP13 launch');
        await page.getByTestId('milestone-target').fill('2027-03-04');
        const createdResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/milestones` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('milestone-submit').click();
        const created = await bounded(createdResponse);
        assert.equal(created.status(), 201);
        const milestone = await created.json();
        assert.equal(milestone.state, 'active');
        assert.equal(milestone.target_date, '2027-03-04');
        assert.equal(milestone.progress.total, 0);
        await expect(page.getByTestId('milestone-detail-name')).toHaveText(
          'WP13 launch',
        );
        // An empty group is never reported as complete.
        await expect(
          page.getByTestId('milestone-progress-empty'),
        ).toBeVisible();
        await expect(page.getByTestId('milestone-complete')).toHaveCount(0);
        await expect(
          page.getByTestId('milestone-detail').locator('time'),
        ).toHaveAttribute('datetime', '2027-03-04');
        await expect(page.getByTestId('milestone-detail')).toContainText(
          longDate('2027-03-04'),
        );

        // Editing adopts the accepted record, so the detail and its ETag follow
        // the write instead of only refreshing the list.
        await page.getByTestId('milestone-edit').click();
        await expect(page.getByTestId('milestone-target')).toHaveValue(
          '2027-03-04',
        );
        await page.getByTestId('milestone-target').fill('2027-03-05');
        const editedResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/milestones/${milestone.id}` &&
            response.request().method() === 'PATCH',
        );
        await page.getByTestId('milestone-submit').click();
        const edited = await bounded(editedResponse);
        assert.equal(edited.status(), 200);
        const updated = await edited.json();
        assert.equal(updated.version, milestone.version + 1);
        assert.equal(updated.target_date, '2027-03-05');
        assert.equal(edited.headers().etag, `"${updated.version}"`);
        await expect(page.getByTestId('milestone-detail-name')).toHaveText(
          'WP13 launch',
        );
        await expect(page.getByTestId('milestone-detail')).toContainText(
          longDate('2027-03-05'),
        );
        await expect(
          page.getByTestId('milestone-progress-empty'),
        ).toBeVisible();

        // Membership is optional and local: opening a task detail must not read
        // it, and assigning never starts or finishes work.
        let membershipReads = 0;
        const observeMembership = (request) => {
          if (
            request.method() === 'GET' &&
            new URL(request.url()).pathname ===
              `/api/v1/tasks/${open.id}/milestone`
          )
            membershipReads += 1;
        };
        page.on('request', observeMembership);
        try {
          await navigate(`#projects/${project.id}`);
          await taskDetail(open.id);
          assert.equal(membershipReads, 0);
          await page.getByTestId('task-milestone-open').click();
          await expect(page.getByTestId('task-milestone-current')).toHaveText(
            'Not assigned to a milestone',
          );
          assert.equal(membershipReads, 1);
          await page
            .getByTestId('task-milestone-select')
            .selectOption(milestone.id);
          const assignedResponse = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                `/api/v1/tasks/${open.id}/milestone` &&
              response.request().method() === 'PUT',
          );
          await page.getByTestId('task-milestone-assign').click();
          const assigned = await bounded(assignedResponse);
          assert.equal(assigned.status(), 200);
          const membership = await assigned.json();
          assert.equal(membership.milestone_id, milestone.id);
          assert.equal(membership.task_version, open.version + 1);
          await expect(page.getByTestId('task-milestone-current')).toHaveText(
            'Milestone: WP13 launch',
          );
          const afterAssign = await coreApi('GET', `/tasks/${open.id}`);
          assert.equal(afterAssign.lifecycle, 'open');
          assert.equal(afterAssign.active_claim, null);
          assert.equal(afterAssign.completion, null);

          await backToTasks();
          await taskDetail(finished.id);
          await page.getByTestId('task-milestone-open').click();
          await page
            .getByTestId('task-milestone-select')
            .selectOption(milestone.id);
          const secondAssignedResponse = page.waitForResponse(
            (response) =>
              new URL(response.url()).pathname ===
                `/api/v1/tasks/${finished.id}/milestone` &&
              response.request().method() === 'PUT',
          );
          await page.getByTestId('task-milestone-assign').click();
          const secondAssigned = await bounded(secondAssignedResponse);
          assert.equal(secondAssigned.status(), 200);
          assert.equal(
            (await secondAssigned.json()).milestone_id,
            milestone.id,
          );
        } finally {
          page.off('request', observeMembership);
        }

        // Derived progress comes from the scoped detail, not from a local guess.
        await navigate(`#projects/${project.id}/milestones`);
        await page.getByTestId(`milestone-open-${milestone.id}`).click();
        await expect(page.getByTestId('milestone-progress-done')).toHaveText(
          '1 of 2 done',
        );
        await expect(page.getByTestId('milestone-progress-open')).toHaveText(
          '1 open',
        );
        await expect(
          page.getByTestId('milestone-progress-in-progress'),
        ).toHaveText('0 in progress');
        await expect(
          page.getByTestId('milestone-progress-cancelled'),
        ).toHaveText('0 cancelled');
        await expect(page.getByTestId('milestone-complete')).toHaveCount(0);
        await expect(
          page.getByTestId('milestone-tasks').locator('li'),
        ).toHaveCount(2);

        // A live reopen changes the denominator truthfully on the next read.
        const current = await coreApi('GET', `/tasks/${finished.id}`);
        const reopened = await coreApi(
          'POST',
          `/tasks/${finished.id}/reopen`,
          {},
          current.version,
        );
        assert.equal(reopened.lifecycle, 'open');
        await navigate(`#projects/${project.id}`);
        await navigate(`#projects/${project.id}/milestones`);
        await page.getByTestId(`milestone-open-${milestone.id}`).click();
        await expect(page.getByTestId('milestone-progress-done')).toHaveText(
          '0 of 2 done',
        );
        await expect(page.getByTestId('milestone-complete')).toHaveCount(0);

        // -------------------------------------------------------------------
        // Calendar: the same authored days, read-only, with scoped links.
        // -------------------------------------------------------------------
        const due = await coreApi('GET', `/tasks/${open.id}`);
        const duePatch = await coreApi(
          'PATCH',
          `/tasks/${open.id}`,
          { due_date: '2027-03-05' },
          due.version,
        );
        assert.equal(duePatch.due_date, '2027-03-05');

        // The month is reached through the real navigation controls, so the
        // calendar never depends on a hash or a wall-clock assumption.
        const openCalendarMonth = async (monthStart) => {
          await navigate(`#projects/${project.id}/calendar`);
          const range = page.getByTestId('calendar-range');
          await expect(range).toBeVisible();
          await expect(
            page.getByTestId('project-calendar-open'),
          ).toHaveAttribute('aria-current', 'page');
          for (let step = 0; step < 240; step += 1) {
            const current = await range.getAttribute('data-from');
            if (current === monthStart) return;
            await (
              current !== null && current < monthStart
                ? page.getByTestId('calendar-next')
                : page.getByTestId('calendar-previous')
            ).click();
          }
          throw new Error(`calendar month ${monthStart} was never current`);
        };

        await openCalendarMonth('2027-03-01');
        // An authored DATE keeps its day whatever the timezone is.
        await expect(page.getByTestId('calendar-range')).toContainText(
          longDate('2027-03-01'),
        );
        await expect(page.getByTestId('calendar-range')).toContainText(
          longDate('2027-03-31'),
        );
        const calendarDay = page.getByTestId('calendar-day-2027-03-05');
        await expect(calendarDay).toBeVisible();
        await expect(
          calendarDay.getByTestId(`calendar-milestone-${milestone.id}`),
        ).toHaveAttribute(
          'href',
          `#projects/${project.id}/milestones/${milestone.id}`,
        );
        const calendarTask = calendarDay.getByTestId(
          `calendar-task-${open.id}`,
        );
        await expect(calendarTask).toContainText('WP13 open member');
        await expect(calendarTask).toContainText('task #');

        // Keyboard and touch: the compact row is a real target that opens the
        // existing task workflow hash.
        await assertMinimumTarget(calendarTask);
        await calendarTask.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('task-edit-form')).toBeVisible();
        assert.equal(
          await page.evaluate(() => globalThis.location.hash),
          `#projects/${project.id}`,
        );

        // A month with no authored days is empty, not an error.
        await openCalendarMonth('2027-02-01');
        await expect(page.getByTestId('calendar-empty')).toBeVisible();

        // A milestone entry reuses the existing milestones view with one scoped
        // selection, so the milestones root behaviour is unchanged. This leaves
        // the already opened milestone detail current for the archive flow.
        await openCalendarMonth('2027-03-01');
        await page.getByTestId(`calendar-milestone-${milestone.id}`).click();
        await expect(page).toHaveURL(
          new RegExp(`#projects/${project.id}/milestones/${milestone.id}$`),
        );
        await expect(page.getByTestId('milestone-detail-name')).toHaveText(
          'WP13 launch',
        );
        console.log(
          'PASS WP13 calendar preserves authored days and scopes navigation',
        );

        // Archive keeps the accepted record in the open detail, hides the group
        // from the active-only default, and keeps its members readable.
        const archivedResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname ===
              `/api/v1/projects/${project.id}/milestones/${milestone.id}/archive` &&
            response.request().method() === 'POST',
        );
        await page.getByTestId('milestone-archive').click();
        const archived = await bounded(archivedResponse);
        assert.equal(archived.status(), 200);
        const archivedRecord = await archived.json();
        assert.equal(archivedRecord.state, 'archived');
        await expect(page.getByTestId('milestone-detail-name')).toHaveText(
          'WP13 launch',
        );
        await expect(
          page
            .getByTestId('milestone-detail')
            .getByText('Archived', { exact: true }),
        ).toBeVisible();
        await expect(page.getByTestId('milestone-empty')).toBeVisible();
        await page.getByTestId('milestone-include-archived').check();
        await expect(
          page.getByTestId(`milestone-open-${milestone.id}`),
        ).toBeVisible();
        await page.getByTestId(`milestone-open-${milestone.id}`).click();
        await expect(page.getByTestId('milestone-detail-name')).toHaveText(
          'WP13 launch',
        );
        await expect(
          page.getByTestId('milestone-tasks').locator('li'),
        ).toHaveCount(2);

        // Filtered member navigation uses the existing task workflow hash.
        const member = page.getByTestId(`milestone-task-${open.id}`);
        await assertMinimumTarget(member);
        await member.focus();
        await page.keyboard.press('Enter');
        // The existing openTask helper returns to the root project hash and then
        // opens the selected task through the normal draft selection.
        await expect(page).toHaveURL(new RegExp(`#projects/${project.id}$`));
        assert.equal(
          await page.evaluate(() => globalThis.location.hash),
          `#projects/${project.id}`,
        );
        await expect(page.getByTestId('task-edit-form')).toBeVisible();

        await page.setViewportSize({ width: 390, height: 844 });
        await noOverflow();
        await assertMinimumTarget(page.getByTestId('project-milestones-open'));
        await scanCurrent('WP13 milestones');
        await screenshot('wp13-milestones-phone-en-dark.png');

        // WP14 context history: the owner opts in and back out explicitly.
        // coreApi already prefixes /api/v1, so the route here is project-scoped.
        const policyPath = `/projects/${project.id}/context-policy`;
        await navigate(`#projects/${project.id}/manage`);
        await expect(page.getByTestId('project-manage-view')).toBeVisible();
        const contextToggle = page.getByTestId('project-context-policy');
        const contextSave = page.getByTestId('project-context-policy-save');
        // Loading the default-off policy never writes and states its bounds.
        await expect(contextToggle).toBeEnabled();
        await expect(contextToggle).not.toBeChecked();
        await expect(contextSave).toBeDisabled();
        await expect(
          page.getByTestId('project-context-policy-bounds'),
        ).toContainText('256');
        await expect(
          page.getByTestId('project-context-policy-access'),
        ).toContainText('Disabling stops new copies');
        assert.equal((await coreApi('GET', policyPath)).mode, 'disabled');

        await contextToggle.check();
        await expect(contextSave).toBeEnabled();
        const contextOnResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `/api/v1${policyPath}` &&
            response.request().method() === 'PUT',
        );
        await contextSave.click();
        const contextOn = await bounded(contextOnResponse);
        assert.equal(contextOn.status(), 200);
        assert.equal((await contextOn.json()).mode, 'enabled');
        await expect(
          page.getByTestId('project-context-policy-saved'),
        ).toBeVisible();
        assert.equal((await coreApi('GET', policyPath)).mode, 'enabled');

        await expect(contextToggle).toBeChecked();
        await contextToggle.uncheck();
        await expect(contextSave).toBeEnabled();
        const contextOffResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `/api/v1${policyPath}` &&
            response.request().method() === 'PUT',
        );
        await contextSave.click();
        const contextOff = await bounded(contextOffResponse);
        assert.equal(contextOff.status(), 200);
        assert.equal((await contextOff.json()).mode, 'disabled');
        await expect(
          page.getByTestId('project-context-policy-saved'),
        ).toBeVisible();
        assert.equal((await coreApi('GET', policyPath)).mode, 'disabled');
        console.log(
          'PASS WP14 context history is an explicit owner project opt-in',
        );
        // -------------------------------------------------------------------
        // Timeline: the same authored days on one axis, read-only, with the
        // same scoped links, an explicit absent-dated hint and the existing
        // lifecycle vocabulary. This runs at the phone width the milestone
        // flow above already selected, so the axis and the touch targets are
        // exercised in the responsive fixture for both engines.
        // -------------------------------------------------------------------
        const openTimelineMonth = async (monthStart) => {
          await navigate(`#projects/${project.id}/timeline`);
          const range = page.getByTestId('timeline-range');
          await expect(range).toBeVisible();
          await expect(
            page.getByTestId('project-timeline-open'),
          ).toHaveAttribute('aria-current', 'page');
          for (let step = 0; step < 240; step += 1) {
            const current = await range.getAttribute('data-from');
            if (current === monthStart) return;
            await (
              current !== null && current < monthStart
                ? page.getByTestId('timeline-next')
                : page.getByTestId('timeline-previous')
            ).click();
          }
          throw new Error(`timeline month ${monthStart} was never current`);
        };

        // The WP13 fixture milestone was archived by the archive flow above, and
        // this projection is correctly active-only, so it must not reappear.
        // Create a separate active synthetic milestone on the identical authored
        // day before the view mounts, instead of weakening the product to match
        // the old fixture.
        const activeMilestone = await coreApi(
          'POST',
          `/projects/${project.id}/milestones`,
          {
            name: 'WP15 active timeline milestone',
            description: '',
            target_date: '2027-03-05',
          },
        );
        assert.equal(activeMilestone.state, 'active');
        assert.equal(activeMilestone.target_date, '2027-03-05');
        await openTimelineMonth('2027-03-01');
        // An authored DATE keeps its day whatever the timezone is.
        await expect(page.getByTestId('timeline-range')).toContainText(
          longDate('2027-03-01'),
        );
        await expect(page.getByTestId('timeline-range')).toContainText(
          longDate('2027-03-31'),
        );
        const timelineDay = page.getByTestId('timeline-day-2027-03-05');
        await expect(timelineDay).toBeVisible();
        await expect(
          timelineDay.getByTestId(`timeline-milestone-${activeMilestone.id}`),
        ).toHaveAttribute(
          'href',
          `#projects/${project.id}/milestones/${activeMilestone.id}`,
        );
        // The archived milestone keeps its authored target but stays out of the
        // active-only projection, and no other day group carries it either.
        await expect(
          page.getByTestId(`timeline-milestone-${milestone.id}`),
        ).toHaveCount(0);
        const timelineTask = timelineDay.getByTestId(
          `timeline-task-${open.id}`,
        );
        await expect(timelineTask).toContainText('WP13 open member');
        await expect(timelineTask).toContainText('task #');
        // A due-dated task is on the page, and the undated member is reported
        // by an explicit hint instead of being silently dropped.
        await expect(page.getByTestId('timeline-undated')).toBeVisible();
        await expect(
          page.getByTestId('timeline-dependencies-incomplete'),
        ).toHaveCount(0);
        // The visual date axis is decorative: the day-grouped list is the
        // accessible equivalent and the page still fits the phone width.
        await noOverflow();
        await scanCurrent('WP15 timeline');

        // The lifecycle filter reuses the existing vocabulary and narrows the
        // projection without changing any task state.
        await page.getByTestId('timeline-lifecycle').selectOption('done');
        await expect(page.getByTestId(`timeline-task-${open.id}`)).toHaveCount(
          0,
        );
        await expect(
          page.getByTestId(`timeline-milestone-${activeMilestone.id}`),
        ).toBeVisible();
        await page.getByTestId('timeline-lifecycle').selectOption('open');
        await expect(timelineTask).toBeVisible();
        // Resetting the lifecycle filter clears the previous projection and
        // reloads the same range asynchronously, so the compact row is measured
        // only after the fresh timeline response and its rendered locator. The
        // expected response is the exact project timeline GET for the current
        // range with no lifecycle or cursor filter, and it must succeed.
        const rangeFrom = await page
          .getByTestId('timeline-range')
          .getAttribute('data-from');
        const rangeTo = await page
          .getByTestId('timeline-range')
          .getAttribute('data-to');
        assert.notEqual(rangeFrom, null);
        assert.notEqual(rangeTo, null);
        const reloadedTimeline = page.waitForResponse((response) => {
          const url = new URL(response.url());
          return (
            url.pathname === `/api/v1/projects/${project.id}/timeline` &&
            response.request().method() === 'GET' &&
            url.searchParams.get('from_date') === rangeFrom &&
            url.searchParams.get('to_date') === rangeTo &&
            !url.searchParams.has('lifecycle') &&
            !url.searchParams.has('cursor') &&
            response.status() === 200
          );
        });
        await page.getByTestId('timeline-lifecycle').selectOption('');
        await bounded(reloadedTimeline);
        await expect(timelineTask).toBeVisible();

        // Keyboard and touch: the compact row is a real target that opens the
        // existing task workflow hash.
        await assertMinimumTarget(timelineTask);
        await timelineTask.focus();
        await page.keyboard.press('Enter');
        await expect(page.getByTestId('task-edit-form')).toBeVisible();
        assert.equal(
          await page.evaluate(() => globalThis.location.hash),
          `#projects/${project.id}`,
        );

        // A month with no authored days is empty, not an error.
        await openTimelineMonth('2027-02-01');
        await expect(page.getByTestId('timeline-empty')).toBeVisible();
        // The case ends where it started for the rest of the flow: the scoped
        // timeline tab is current and the empty state is the only content.
        await expect(page.getByTestId('project-timeline-open')).toHaveAttribute(
          'aria-current',
          'page',
        );
        console.log(
          'PASS WP15 timeline projects authored days read-only with scoped links',
        );
      } finally {
        await page.setViewportSize(previousViewport);
        if (previousHash !== '') await navigate(previousHash);
        await display(previousLocale, previousTheme);
      }
    },
    { responsive: true },
  );

  await check(
    'browser execution has no unhandled errors, broken assets or external asset requests',
    async () => {
      assert.equal(runtime.pageErrors, 0);
      assert.deepEqual(runtime.consoleErrors, []);
      assert.equal(runtime.failedAssets, 0);
      assert.equal(runtime.externalRequests, 0);
    },
    { responsive: true, networkFree: true },
  );
  await writeFile(
    join(fixture.screenshotDir, 'accessibility-summary.json'),
    `${JSON.stringify({ browser: browserType === webkit ? 'WebKit' : 'Chromium', checks: passed, scans: accessibility, limitations: ['Browser automation with emulated viewports. Physical iPad Safari and manual accessibility results are recorded separately.'] }, null, 2)}\n`,
    { mode: 0o600 },
  );
  console.log(
    `Interface assertions passed (${passed} checks, ${accessibility.length} accessibility scans).`,
  );
} catch (caught) {
  await reportFailure(caught);
  process.exitCode = 1;
} finally {
  await Promise.allSettled(contexts.map((value) => value.close()));
  await browser?.close();
}
