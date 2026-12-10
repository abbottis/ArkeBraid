import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';

let app: FastifyInstance | undefined;
let root: string | undefined;
afterEach(async () => {
  await app?.close();
  if (root) await rm(root, { recursive: true, force: true });
  app = undefined;
  root = undefined;
});
async function fixture(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'arkebraid-static-'));
  await mkdir(join(root, 'assets'));
  for (const [path, body] of Object.entries({
    'index.html':
      '<!doctype html><html lang="en"><title>ArkeBraid</title></html>',
    'bootstrap.js': 'document.documentElement.dataset.theme = "light";',
    'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'assets/index-12345678.js': 'export const ready = true;',
    'assets/index-12345678.css': 'html {color: black}',
  }))
    await writeFile(join(root, path), body);
  return root;
}
describe('production static routes', () => {
  it('serves only known build assets with MIME, CSP and deliberate caching', async () => {
    app = buildApp({ logger: false, web: { root: await fixture() } });
    const html = await app.inject('/');
    expect(html.statusCode).toBe(200);
    expect(html.headers['content-type']).toMatch(/text\/html/);
    expect(html.headers['cache-control']).toBe('no-store');
    expect(html.headers['referrer-policy']).toBe('same-origin');
    const csp = html.headers['content-security-policy'];
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).not.toContain('unsafe-inline');
    expect(html.headers['x-content-type-options']).toBe('nosniff');
    const script = await app.inject('/assets/index-12345678.js');
    expect(script.statusCode).toBe(200);
    expect(script.headers['content-type']).toMatch(/javascript/);
    expect(script.headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    );
    expect(
      (await app.inject('/assets/index-12345678.css')).headers['content-type'],
    ).toMatch(/text\/css/);
    expect((await app.inject('/bootstrap.js')).headers['cache-control']).toBe(
      'no-store',
    );
    const head = await app.inject({ method: 'HEAD', url: '/' });
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
  });
  it('keeps unknown API, health, traversal and private paths outside the UI', async () => {
    app = buildApp({ logger: false, web: { root: await fixture() } });
    for (const path of [
      '/api/v1/unknown',
      '/health/unknown',
      '/.env',
      '/package.json',
      '/assets/index-12345678.js.map',
      '/assets/../index.html',
      '/assets/%2e%2e/index.html',
      '/missing',
    ]) {
      const response = await app.inject(path);
      expect(response.statusCode, path).toBe(404);
      expect(response.headers['content-type'], path).toMatch(
        /application\/json/,
      );
    }
    expect((await app.inject({ method: 'POST', url: '/' })).statusCode).toBe(
      404,
    );
  });
  it('fails startup if the bundle is missing instead of silently dropping the UI', async () => {
    const directory = await fixture();
    await rm(join(directory, 'index.html'));
    app = buildApp({ logger: false, web: { root: directory } });
    await expect(app.ready()).rejects.toThrow();
  });
  it('rejects symlinks and unexpected source/map files in the published assets', async () => {
    const directory = await fixture();
    await symlink(
      join(directory, 'index.html'),
      join(directory, 'assets/leak-12345678.js'),
    );
    app = buildApp({ logger: false, web: { root: directory } });
    await expect(app.ready()).rejects.toThrow(/Unexpected web build asset/);
  });
  it('rejects a symlinked asset directory', async () => {
    const directory = await fixture();
    await rm(join(directory, 'assets'), { recursive: true });
    await symlink(directory, join(directory, 'assets'));
    app = buildApp({ logger: false, web: { root: directory } });
    await expect(app.ready()).rejects.toThrow(/Invalid web build directory/);
  });
});
