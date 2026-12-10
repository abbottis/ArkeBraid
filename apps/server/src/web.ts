import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import staticFiles from '@fastify/static';
import type { FastifyPluginAsync } from 'fastify';
import { isUiPath } from './authorization/policies.js';

/** Only build-owned files receive routes. Unknown API and filesystem paths stay JSON 404s. */
export const webRoutes: FastifyPluginAsync<{ root: string }> = async (
  app,
  { root },
) => {
  if (
    !(await lstat(root)).isDirectory() ||
    !(await lstat(join(root, 'assets'))).isDirectory()
  )
    throw new Error('Invalid web build directory');
  const assets = await readdir(join(root, 'assets'), { withFileTypes: true });
  const files = [
    ['/', 'index.html'],
    ['/bootstrap.js', 'bootstrap.js'],
    ['/favicon.svg', 'favicon.svg'],
    ...assets.map((entry) => {
      const path = `/assets/${entry.name}`;
      if (!entry.isFile() || !isUiPath(path))
        throw new Error('Unexpected web build asset');
      return [path, `assets/${entry.name}`];
    }),
  ];
  if (assets.length === 0) throw new Error('Missing web build assets');
  for (const pair of files) {
    const filename = pair[1];
    if (!filename || !(await lstat(join(root, filename))).isFile())
      throw new Error('Missing or invalid web build file');
  }
  await app.register(staticFiles, { root, serve: false });
  for (const [url, filename] of files) {
    if (!url || !filename) throw new Error('Invalid web build route');
    app.get(
      url,
      { config: { accessPolicy: 'ui' } },
      async (_request, reply) => {
        const immutable = url.startsWith('/assets/');
        reply.header(
          'Cache-Control',
          immutable ? 'public, max-age=31536000, immutable' : 'no-store',
        );
        return reply.sendFile(filename, { cacheControl: false });
      },
    );
  }
};
