import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
const readPackage = (file) => JSON.parse(read(file));
const { version, engines } = readPackage('package.json');
const tag = process.argv[2];

if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
  throw new Error('The ArkeBraid version must be a SemVer release version.');
}
if (tag !== undefined && tag !== `v${version}`) {
  throw new Error(`The release tag must match v${version}.`);
}
for (const directory of ['adapters', 'apps', 'packages']) {
  for (const entry of readdirSync(new URL(directory, root), {
    withFileTypes: true,
  })) {
    if (!entry.isDirectory()) continue;
    const manifest = `${directory}/${entry.name}/package.json`;
    if (readPackage(manifest).version !== version) {
      throw new Error(`${manifest} must use version ${version}.`);
    }
  }
}

const nodeVersion = read('.nvmrc').trim();
const dockerNodeVersion = read('Dockerfile').match(
  /^ARG NODE_VERSION=(\S+)$/m,
)?.[1];
if (nodeVersion !== engines.node || nodeVersion !== dockerNodeVersion) {
  throw new Error(
    'The Node.js version must match across .nvmrc, package.json and Dockerfile.',
  );
}
