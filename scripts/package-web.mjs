import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../apps/web/dist/', import.meta.url));
const target = fileURLToPath(
  new URL('../apps/server/public/', import.meta.url),
);
// A fresh destination prevents removed bundles from surviving a later build.
await readdir(source);
await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });
await cp(source, target, { recursive: true, dereference: false });
