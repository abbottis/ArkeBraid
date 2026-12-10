#!/usr/bin/env node
// Focused P7.2 gallery verification: builds the dev-only gallery, serves the
// built output locally, and runs Playwright/Axe checks. It does not start the
// server, run product suites or contact any provider.
/* global document, getComputedStyle */
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const root = fileURLToPath(new URL('..', import.meta.url));
const distGallery = join(root, 'apps/web/dist-gallery');
const distProduction = join(root, 'apps/web/dist');

const checks = [];
const axeResults = [];

// This VPS does not expose the Chromium runtime libraries system-wide. A
// Set CHROMIUM_LIB_PATH when a test host uses a separate library directory.
const chromiumLibPath = process.env.CHROMIUM_LIB_PATH;
if (chromiumLibPath && existsSync(chromiumLibPath)) {
  process.env.LD_LIBRARY_PATH = `${chromiumLibPath}${process.env.LD_LIBRARY_PATH ? `:${process.env.LD_LIBRARY_PATH}` : ''}`;
}

function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
}

function run(label, args) {
  const result = spawnSync('pnpm', args, { cwd: root, stdio: 'inherit' });
  if (result.status !== 0)
    throw new Error(`${label} failed (exit ${result.status})`);
}

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(path)));
    else files.push(path);
  }
  return files;
}

const localeExpectations = {
  en: {
    title: 'UI state gallery',
    retryAction: 'Retry delivery',
    stateFailed: 'Failed',
    pending: 'Pending',
    retryQueued: 'Retry queued. The delivery will run again.',
    conflictResolved: 'Conflict resolved.',
    useLatest: 'Use latest',
    emptyTitle: 'No projects yet',
  },
  de: {
    title: 'UI-Zustandsgalerie',
    retryAction: 'Zustellung wiederholen',
    stateFailed: 'Fehlgeschlagen',
    pending: 'Ausstehend',
    retryQueued: 'Wiederholung eingereiht. Die Zustellung läuft erneut.',
    conflictResolved: 'Konflikt gelöst.',
    useLatest: 'Neueste verwenden',
    emptyTitle: 'Noch keine Projekte',
  },
  es: {
    title: 'Galería de estados de la interfaz',
    retryAction: 'Reintentar entrega',
    stateFailed: 'Fallida',
    pending: 'Pendiente',
    retryQueued: 'Reintento en cola. La entrega se ejecutará de nuevo.',
    conflictResolved: 'Conflicto resuelto.',
    useLatest: 'Usar la más reciente',
    emptyTitle: 'Aún no hay proyectos',
  },
  fr: {
    title: "Galerie des états de l'interface",
    retryAction: 'Réessayer la livraison',
    stateFailed: 'Échouée',
    pending: 'En attente',
    retryQueued: 'Nouvelle tentative en file. La livraison reprendra.',
    conflictResolved: 'Conflit résolu.',
    useLatest: 'Utiliser la plus récente',
    emptyTitle: 'Aucun projet pour le moment',
  },
};

const quickSwitcherExpectations = {
  en: {
    trigger: 'Search or command',
    openQuestions: 'Open questions',
    resumableWork: 'Resumable work',
    newTask: 'New task',
    noResults: 'No matching results.',
  },
  de: {
    trigger: 'Suchen oder Befehl',
    openQuestions: 'Offene Fragen',
    resumableWork: 'Fortsetzbare Arbeit',
    newTask: 'Neue Aufgabe',
    noResults: 'Keine passenden Ergebnisse.',
  },
  es: {
    trigger: 'Buscar o comando',
    openQuestions: 'Preguntas abiertas',
    resumableWork: 'Trabajo reanudable',
    newTask: 'Nueva tarea',
    noResults: 'No hay resultados que coincidan.',
  },
  fr: {
    trigger: 'Rechercher ou commander',
    openQuestions: 'Questions ouvertes',
    resumableWork: 'Travail à reprendre',
    newTask: 'Nouvelle tâche',
    noResults: 'Aucun résultat correspondant.',
  },
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};

async function startGalleryServer() {
  const server = createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(
        new URL(request.url, 'http://localhost').pathname,
      );
      const relative = pathname === '/' ? 'gallery.html' : pathname.slice(1);
      const filePath = join(distGallery, relative);
      if (!filePath.startsWith(distGallery + sep)) {
        response.writeHead(403).end('Forbidden');
        return;
      }
      const body = await readFile(filePath);
      response.writeHead(200, {
        'content-type':
          MIME_TYPES[extname(filePath)] ?? 'application/octet-stream',
      });
      response.end(body);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

async function verifyProductionBuildExcludesGallery() {
  let files;
  try {
    files = await walk(distProduction);
  } catch {
    check('production build exists', false, `missing ${distProduction}`);
    return;
  }
  const productionIndex = await readFile(
    join(distProduction, 'index.html'),
    'utf8',
  );
  const galleryNamed = files.filter((file) =>
    file.split(sep).pop().toLowerCase().includes('gallery'),
  );
  const leaking = [];
  for (const file of files.filter((item) => /\.(js|css|html)$/.test(item))) {
    const body = await readFile(file, 'utf8');
    if (
      /gallery-fixture-delivery|UI-Zustandsgalerie|UI state gallery/i.test(body)
    ) {
      leaking.push(file);
    }
  }
  check(
    'production build excludes the gallery entry and fixture strings',
    galleryNamed.length === 0 &&
      leaking.length === 0 &&
      !productionIndex.toLowerCase().includes('gallery') &&
      !productionIndex.includes('gallery-main'),
    JSON.stringify({
      galleryNamed,
      leaking,
      indexLength: productionIndex.length,
    }),
  );
}

async function main() {
  run('contracts build', ['--filter', '@arkebraid/contracts', 'build']);
  run('i18n build', ['--filter', '@arkebraid/i18n', 'build']);
  run('production web build', ['--filter', '@arkebraid/web', 'build']);
  run('gallery build', ['--filter', '@arkebraid/web', 'build:gallery']);
  await verifyProductionBuildExcludesGallery();

  const { server, url } = await startGalleryServer();
  const browser = await chromium.launch();
  const browserVersion = await browser.version();
  try {
    const context = await browser.newContext({
      viewport: { width: 1180, height: 900 },
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('[data-testid="gallery-loading"]');
    await page.waitForSelector('[data-testid="gallery-success"]');

    const stateIds = await page.evaluate(() =>
      [...document.querySelectorAll('.gallery-panel')].map((panel) =>
        panel.getAttribute('data-testid'),
      ),
    );
    check(
      'gallery exposes the six agreed states',
      [
        'gallery-loading',
        'gallery-empty',
        'gallery-error',
        'gallery-conflict',
        'gallery-retry',
        'gallery-success',
      ].every((id) => stateIds.includes(id)),
      JSON.stringify(stateIds),
    );

    for (const [locale, expected] of Object.entries(localeExpectations)) {
      await page.selectOption('#locale-select', locale);
      await page.waitForFunction(
        (title) =>
          document.querySelector('.gallery-heading h1')?.textContent?.trim() ===
          title,
        expected.title,
        { timeout: 5000 },
      );
      const values = await page.evaluate(() => ({
        retryAction: document
          .querySelector('[data-testid="gallery-retry-action"]')
          ?.textContent?.trim(),
        state: document
          .querySelector('[data-testid="gallery-retry-state"]')
          ?.textContent?.trim(),
        emptyTitle: document
          .querySelector('[data-testid="gallery-empty-title"]')
          ?.textContent?.trim(),
        useLatest: document
          .querySelector('[data-testid="gallery-conflict-use-latest"]')
          ?.textContent?.trim(),
      }));
      check(
        `locale ${locale} localizes reused controls`,
        values.retryAction === expected.retryAction &&
          values.state === expected.stateFailed &&
          values.emptyTitle === expected.emptyTitle &&
          values.useLatest === expected.useLatest,
        JSON.stringify(values),
      );
    }
    await page.selectOption('#locale-select', 'en');
    await page.waitForFunction(
      () =>
        document.querySelector('.gallery-heading h1')?.textContent?.trim() ===
        'UI state gallery',
    );

    await page.selectOption('#theme-select', 'dark');
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === 'dark',
    );
    const darkTheme = await page.evaluate(
      () => document.documentElement.dataset.theme,
    );
    check('dark theme applies', darkTheme === 'dark', darkTheme);
    await page.selectOption('#theme-select', 'light');
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === 'light',
    );
    const lightTheme = await page.evaluate(
      () => document.documentElement.dataset.theme,
    );
    check('light theme applies', lightTheme === 'light', lightTheme);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(150);
    const narrow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      panelWidths: [...document.querySelectorAll('.gallery-panel')].map(
        (panel) => Math.round(panel.getBoundingClientRect().width),
      ),
    }));
    check(
      'narrow 390px layout has no horizontal overflow',
      narrow.scrollWidth <= narrow.clientWidth + 1 &&
        narrow.panelWidths.every((width) => width <= narrow.clientWidth + 1),
      JSON.stringify(narrow),
    );

    // WCAG resize baseline: 320 CSS px wide with 200% text expansion.
    await page.setViewportSize({ width: 320, height: 256 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
    await page.waitForTimeout(150);
    const expanded = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      headingWidth: Math.round(
        document.querySelector('.gallery-heading h1')?.getBoundingClientRect()
          .width ?? 0,
      ),
    }));
    check(
      '320px layout at 200% text expansion has no horizontal overflow',
      expanded.scrollWidth <= expanded.clientWidth + 1 &&
        expanded.headingWidth > 0,
      JSON.stringify(expanded),
    );
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '';
    });
    await page.setViewportSize({ width: 1180, height: 900 });

    await page.evaluate(() => document.activeElement?.blur());
    const focusOrder = [];
    for (let index = 0; index < 14; index += 1) {
      await page.keyboard.press('Tab');
      focusOrder.push(
        await page.evaluate(() => {
          const element = document.activeElement;
          return element
            ? element.getAttribute('data-testid') ||
                element.id ||
                String(element.className) ||
                element.tagName
            : null;
        }),
      );
    }
    const requiredFocusTargets = [
      'locale-select',
      'theme-select',
      'gallery-error-retry',
      'gallery-conflict-use-latest',
      'gallery-conflict-keep-editing',
      'gallery-retry-action',
    ];
    check(
      'keyboard focus reaches the gallery controls',
      requiredFocusTargets.every((target) => focusOrder.includes(target)),
      JSON.stringify(focusOrder),
    );
    const outline = await page.evaluate(() => {
      const element = document.activeElement;
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
      };
    });
    check(
      'keyboard focus shows a visible focus outline',
      outline !== null &&
        outline.outlineStyle !== 'none' &&
        Number.parseFloat(outline.outlineWidth) >= 2,
      JSON.stringify(outline),
    );

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const animation = await page.evaluate(() => {
      const element = document.querySelector('.spin');
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        animationName: style.animationName,
        animationDuration: style.animationDuration,
      };
    });
    check(
      'reduced motion disables the spinner animation',
      animation !== null &&
        Number.parseFloat(animation.animationDuration) <= 0.02,
      JSON.stringify(animation),
    );
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    await page.click('[data-testid="gallery-retry-action"]');
    const busy = await page.evaluate(() => ({
      state: document
        .querySelector('[data-testid="gallery-retry-state"]')
        ?.textContent?.trim(),
      disabled: document.querySelector('[data-testid="gallery-retry-action"]')
        ?.disabled,
      live: document
        .querySelector('[data-testid="gallery-live"]')
        ?.textContent?.trim(),
    }));
    check(
      'retry shows deterministic busy state and live feedback',
      busy.state?.includes('Retrying') === true && busy.disabled === true,
      JSON.stringify(busy),
    );
    await page.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="gallery-retry-state"]')
          ?.textContent?.includes('Pending') === true,
      null,
      { timeout: 5000 },
    );
    const queued = await page.evaluate(() => ({
      state: document
        .querySelector('[data-testid="gallery-retry-state"]')
        ?.textContent?.trim(),
      notice: document
        .querySelector('[data-testid="gallery-retry-success"]')
        ?.textContent?.trim(),
      live: document
        .querySelector('[data-testid="gallery-live"]')
        ?.textContent?.trim(),
    }));
    check(
      'retry queues deterministically and announces the queued result',
      queued.state === localeExpectations.en.pending &&
        queued.notice === localeExpectations.en.retryQueued &&
        queued.live === localeExpectations.en.retryQueued,
      JSON.stringify(queued),
    );

    await page.click('[data-testid="gallery-conflict-use-latest"]');
    const conflict = await page.evaluate(() => ({
      outcome: document
        .querySelector('[data-testid="gallery-conflict-outcome"]')
        ?.textContent?.trim(),
      live: document
        .querySelector('[data-testid="gallery-live"]')
        ?.textContent?.trim(),
    }));
    check(
      'stale-version conflict resolves and announces the outcome',
      conflict.outcome === localeExpectations.en.conflictResolved &&
        conflict.live === localeExpectations.en.conflictResolved,
      JSON.stringify(conflict),
    );

    // --- P7.5 quick switcher: open/close, keyboard, touch, search, drafts ---
    await page.setViewportSize({ width: 1180, height: 900 });
    await page.selectOption('#locale-select', 'en');
    await page.selectOption('#theme-select', 'light');
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === 'light',
    );
    await page.evaluate(() => document.activeElement?.blur());

    const triggerBox = await page
      .getByTestId('quick-switcher-trigger')
      .boundingBox();
    check(
      'quick switcher trigger is visible and touch-sized',
      triggerBox !== null && triggerBox.width >= 44 && triggerBox.height >= 44,
      JSON.stringify(triggerBox),
    );

    await page.focus('[data-testid="gallery-quick-draft"]');
    await page.fill('[data-testid="gallery-quick-draft"]', 'Draft survives');
    await page.keyboard.press('Control+K');
    await page.waitForSelector('[data-testid="quick-switcher"]');
    const opened = await page.evaluate(() => ({
      open: document
        .querySelector('[data-testid="quick-switcher"]')
        ?.matches(':open'),
      focused: document.activeElement?.getAttribute('data-testid'),
    }));
    check(
      'Command/Ctrl+K opens the switcher and focuses the query',
      opened.open === true && opened.focused === 'quick-switcher-input',
      JSON.stringify(opened),
    );

    await page.fill('[data-testid="quick-switcher-input"]', 'fixture');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-quick-row]').length >= 7,
      null,
      { timeout: 5000 },
    );
    const search = await page.evaluate(() => ({
      requests:
        document.querySelector('[data-testid="gallery-quick-requests"]')
          ?.textContent ?? '',
      kinds: [...document.querySelectorAll('.quick-switcher-kind')].map(
        (node) => node.textContent?.trim(),
      ),
      rows: [...document.querySelectorAll('[data-quick-row]')].map((row) =>
        row.textContent?.trim(),
      ),
    }));
    check(
      'switcher queries the existing /search endpoint',
      search.requests.includes('/search?q=fixture&limit=20'),
      search.requests,
    );
    check(
      'switcher renders project, task, question and idea results',
      search.kinds.includes('Project') &&
        search.kinds.includes('Task') &&
        search.kinds.includes('Question') &&
        search.kinds.includes('Idea') &&
        search.rows.some((row) => row?.includes('Fixture task')),
      JSON.stringify(search.kinds),
    );

    await page.focus('[data-testid="quick-switcher-input"]');
    for (let index = 0; index < 5; index += 1) {
      await page.keyboard.press('ArrowDown');
    }
    const selected = await page.evaluate(() => ({
      row: document.activeElement?.hasAttribute('data-quick-row') ?? false,
      text: document.activeElement?.textContent?.trim(),
    }));
    check(
      'arrow keys move through shortcuts and results',
      selected.row === true && selected.text?.includes('Fixture task') === true,
      JSON.stringify(selected),
    );
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="quick-switcher"]') === null,
    );
    const taskOutcome = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid="gallery-quick-outcome"]')
          ?.textContent?.trim() ?? '',
    );
    check(
      'Enter opens the selected task through the product callback',
      taskOutcome ===
        'task:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222',
      taskOutcome,
    );
    await page.keyboard.press('Control+K');
    await page.waitForSelector('[data-testid="quick-switcher"]');
    await page.fill('[data-testid="quick-switcher-input"]', 'fixture');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-quick-row]').length >= 7,
      null,
      { timeout: 5000 },
    );
    await page.focus('[data-testid="quick-switcher-input"]');
    await page.keyboard.press('ArrowUp');
    const lastRow = await page.evaluate(() => ({
      row: document.activeElement?.hasAttribute('data-quick-row') ?? false,
      text: document.activeElement?.textContent?.trim(),
    }));
    check(
      'ArrowUp from the query reaches the last result',
      lastRow.row === true && lastRow.text?.includes('Fixture idea') === true,
      JSON.stringify(lastRow),
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="quick-switcher"]') === null,
    );
    const restored = await page.evaluate(() => ({
      focused: document.activeElement?.getAttribute('data-testid'),
      draft: document.querySelector('[data-testid="gallery-quick-draft"]')
        ?.value,
    }));
    check(
      'Escape closes the switcher, restores focus and preserves the draft',
      restored.focused === 'gallery-quick-draft' &&
        restored.draft === 'Draft survives',
      JSON.stringify(restored),
    );

    await page.keyboard.press('Control+K');
    await page.waitForSelector('[data-testid="quick-switcher"]');
    await page.fill('[data-testid="quick-switcher-input"]', 'zzz');
    await page.waitForSelector(
      '[data-testid="quick-switcher"] .quick-switcher-empty',
    );
    const empty = await page.evaluate(
      () =>
        document
          .querySelector('[data-testid="quick-switcher"] .quick-switcher-empty')
          ?.textContent?.trim() ?? '',
    );
    check(
      'empty search state is localized',
      empty === quickSwitcherExpectations.en.noResults,
      empty,
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="quick-switcher"]') === null,
    );

    for (const [locale, expected] of Object.entries(
      quickSwitcherExpectations,
    )) {
      await page.selectOption('#locale-select', locale);
      await page.waitForFunction(
        (title) =>
          document.querySelector('.gallery-heading h1')?.textContent?.trim() ===
          title,
        localeExpectations[locale].title,
        { timeout: 5000 },
      );
      const triggerLabel = await page
        .getByTestId('quick-switcher-trigger')
        .getAttribute('aria-label');
      await page.click('[data-testid="quick-switcher-trigger"]');
      await page.waitForSelector('[data-testid="quick-switcher"]');
      const shortcuts = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            '[data-testid="quick-switcher"] .quick-switcher-shortcuts [data-quick-row]',
          ),
        ].map((row) => row.textContent?.trim()),
      );
      check(
        `quick switcher localizes controls in ${locale}`,
        triggerLabel === expected.trigger &&
          shortcuts[0] === expected.openQuestions &&
          shortcuts[1] === expected.resumableWork &&
          shortcuts[2] === expected.newTask,
        JSON.stringify({ triggerLabel, shortcuts }),
      );
      await page.keyboard.press('Escape');
      await page.waitForFunction(
        () => document.querySelector('[data-testid="quick-switcher"]') === null,
      );
    }

    await page.selectOption('#locale-select', 'en');
    await page.waitForFunction(
      () =>
        document.querySelector('.gallery-heading h1')?.textContent?.trim() ===
        'UI state gallery',
    );
    await page.selectOption('#theme-select', 'dark');
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === 'dark',
    );
    await page.click('[data-testid="quick-switcher-trigger"]');
    await page.waitForSelector('[data-testid="quick-switcher"]');
    const dark = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      open: document
        .querySelector('[data-testid="quick-switcher"]')
        ?.matches(':open'),
    }));
    check(
      'switcher opens in the dark theme',
      dark.theme === 'dark' && dark.open === true,
      JSON.stringify(dark),
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="quick-switcher"]') === null,
    );
    await page.selectOption('#theme-select', 'light');
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === 'light',
    );

    const touchContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    const touchPage = await touchContext.newPage();
    const touchErrors = [];
    touchPage.on('pageerror', (error) => touchErrors.push(String(error)));
    await touchPage.goto(url, { waitUntil: 'load' });
    await touchPage.waitForSelector('[data-testid="quick-switcher-trigger"]');
    const touchBox = await touchPage
      .getByTestId('quick-switcher-trigger')
      .boundingBox();
    await touchPage.getByTestId('quick-switcher-trigger').tap();
    await touchPage.waitForSelector('[data-testid="quick-switcher"]');
    await touchPage.fill('[data-testid="quick-switcher-input"]', 'fixture');
    await touchPage.waitForFunction(
      () => document.querySelectorAll('[data-quick-row]').length >= 7,
      null,
      { timeout: 5000 },
    );
    await touchPage
      .locator(
        '[data-testid="quick-switcher"] .quick-switcher-shortcuts [data-quick-row]',
      )
      .first()
      .tap();
    await touchPage.waitForFunction(
      () => document.querySelector('[data-testid="quick-switcher"]') === null,
    );
    const touchOutcome = await touchPage.evaluate(
      () =>
        document
          .querySelector('[data-testid="gallery-quick-outcome"]')
          ?.textContent?.trim() ?? '',
    );
    check(
      'touch opens the switcher and activates a shortcut',
      touchBox !== null &&
        touchBox.width >= 44 &&
        touchBox.height >= 44 &&
        touchOutcome ===
          'nav:#projects/11111111-1111-4111-8111-111111111111/questions',
      JSON.stringify({ touchBox, touchOutcome }),
    );
    check(
      'touch run has no page errors',
      touchErrors.length === 0,
      touchErrors.join('; '),
    );
    await touchContext.close();

    await page.setViewportSize({ width: 1180, height: 900 });
    await page.selectOption('#locale-select', 'en');
    await page.selectOption('#theme-select', 'light');
    await page.waitForFunction(
      () => document.documentElement.dataset.theme === 'light',
    );
    await page.click('[data-testid="quick-switcher-trigger"]');
    await page.waitForSelector('[data-testid="quick-switcher"]');
    await page.fill('[data-testid="quick-switcher-input"]', 'fixture');
    await page.waitForFunction(
      () => document.querySelectorAll('[data-quick-row]').length >= 7,
      null,
      { timeout: 5000 },
    );
    const openScan = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
      .analyze();
    axeResults.push({
      scope: 'quick-switcher-open-en-light-desktop',
      locale: 'en',
      theme: 'light',
      viewport: { width: 1180, height: 900 },
      reducedMotion: 'no-preference',
      violations: openScan.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        nodes: violation.nodes.length,
      })),
      incomplete: openScan.incomplete.map((item) => item.id).sort(),
    });
    check(
      'axe scan quick switcher open has no violations',
      openScan.violations.length === 0,
      JSON.stringify(openScan.violations.map((violation) => violation.id)),
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="quick-switcher"]') === null,
    );

    const scans = [
      {
        name: 'en-light-desktop',
        locale: 'en',
        theme: 'light',
        viewport: { width: 1180, height: 900 },
        reducedMotion: 'no-preference',
      },
      {
        name: 'de-dark-desktop',
        locale: 'de',
        theme: 'dark',
        viewport: { width: 1180, height: 900 },
        reducedMotion: 'no-preference',
      },
      {
        name: 'es-light-narrow',
        locale: 'es',
        theme: 'light',
        viewport: { width: 390, height: 844 },
        reducedMotion: 'no-preference',
      },
      {
        name: 'fr-dark-reduced-motion',
        locale: 'fr',
        theme: 'dark',
        viewport: { width: 1180, height: 900 },
        reducedMotion: 'reduce',
      },
    ];
    for (const scan of scans) {
      await page.setViewportSize(scan.viewport);
      await page.selectOption('#locale-select', scan.locale);
      await page.selectOption('#theme-select', scan.theme);
      await page.emulateMedia({ reducedMotion: scan.reducedMotion });
      await page.waitForFunction(
        (title) =>
          document.querySelector('.gallery-heading h1')?.textContent?.trim() ===
          title,
        localeExpectations[scan.locale].title,
        { timeout: 5000 },
      );
      await page.waitForTimeout(200);
      const result = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      axeResults.push({
        scope: scan.name,
        locale: scan.locale,
        theme: scan.theme,
        viewport: scan.viewport,
        reducedMotion: scan.reducedMotion,
        violations: result.violations.map((violation) => ({
          id: violation.id,
          impact: violation.impact,
          nodes: violation.nodes.length,
        })),
        incomplete: result.incomplete.map((item) => item.id).sort(),
      });
      check(
        `axe scan ${scan.name} has no violations`,
        result.violations.length === 0,
        JSON.stringify(result.violations.map((violation) => violation.id)),
      );
    }

    check(
      'no uncaught page errors',
      pageErrors.length === 0,
      pageErrors.join('; '),
    );
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }

  const failed = checks.filter((item) => !item.ok);
  const summary = {
    node: process.version,
    chromium: browserVersion,
    chromiumLibPath: existsSync(chromiumLibPath) ? chromiumLibPath : null,
    checks: {
      total: checks.length,
      passed: checks.length - failed.length,
      failed: failed.length,
    },
    axe: axeResults,
    results: checks,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (failed.length > 0) process.exitCode = 1;
}

await main();
