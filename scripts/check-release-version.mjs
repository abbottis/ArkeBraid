import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Stable release and opt-in beta prerelease shapes. Numeric identifiers must
// not carry a leading zero, and build metadata is rejected because it is not a
// valid OCI tag component.
const STABLE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const BETA_VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)-beta\.(?:0|[1-9]\d*)$/;
const RELEASE_TAG =
  /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-beta\.(?:0|[1-9]\d*))?$/;
// OCI/Docker tag grammar: a leading alphanumeric or underscore, then up to 127
// of the same set plus dot and dash.
const OCI_TAG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/**
 * Classify a manifest version as 'stable', 'beta' or undefined when it is
 * neither an ordinary X.Y.Z release nor an X.Y.Z-beta.N prerelease.
 *
 * @param {unknown} version
 * @returns {'stable' | 'beta' | undefined}
 */
export function classifyReleaseVersion(version) {
  if (typeof version !== 'string') return undefined;
  if (STABLE_VERSION.test(version)) return 'stable';
  if (BETA_VERSION.test(version)) return 'beta';
  return undefined;
}

/**
 * Require an ordinary SemVer release version or the intended beta prerelease
 * shape.
 *
 * @param {unknown} version
 */
export function assertReleaseVersion(version) {
  if (classifyReleaseVersion(version) === undefined) {
    throw new Error(
      `The ArkeBraid version "${String(version)}" must be a SemVer release (X.Y.Z) or beta prerelease (X.Y.Z-beta.N) version without leading zeros or build metadata.`,
    );
  }
}

/**
 * Require an explicit tag to be an OCI-compatible SemVer tag that equals the
 * manifest version. A missing tag keeps the existing baseline behaviour.
 *
 * @param {string} version
 * @param {unknown} tag
 */
export function assertReleaseTag(version, tag) {
  if (tag === undefined) return;
  if (typeof tag !== 'string' || !RELEASE_TAG.test(tag) || !OCI_TAG.test(tag)) {
    throw new Error(
      `The release tag "${String(tag)}" must be an OCI-compatible SemVer release tag (vX.Y.Z) or beta prerelease tag (vX.Y.Z-beta.N) without leading zeros or build metadata.`,
    );
  }
  if (tag !== `v${version}`) {
    throw new Error(`The release tag must match v${version}.`);
  }
}

function main() {
  const root = new URL('../', import.meta.url);
  const read = (file) => readFileSync(new URL(file, root), 'utf8');
  const readPackage = (file) => JSON.parse(read(file));
  const { version, engines } = readPackage('package.json');
  const tag = process.argv[2];

  assertReleaseVersion(version);
  assertReleaseTag(version, tag);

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
}

// Only run the CLI when this file is executed directly, so the exported checks
// can be imported by the focused local test without a spurious error.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
