import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  assertReleaseTag,
  assertReleaseVersion,
  classifyReleaseVersion,
} from './check-release-version.mjs';

const rootVersion = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
const script = fileURLToPath(
  new URL('./check-release-version.mjs', import.meta.url),
);

const run = (args) =>
  spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });

test('accepts an ordinary stable version', () => {
  assert.equal(classifyReleaseVersion('0.3.0'), 'stable');
  assert.equal(classifyReleaseVersion('1.2.3'), 'stable');
  assert.doesNotThrow(() => assertReleaseVersion('0.3.0'));
  assert.doesNotThrow(() => assertReleaseTag('0.3.0', 'v0.3.0'));
});

test('accepts an OCI-compatible beta prerelease version', () => {
  assert.equal(classifyReleaseVersion('1.0.0-beta.1'), 'beta');
  assert.equal(classifyReleaseVersion('1.0.0-beta.10'), 'beta');
  assert.doesNotThrow(() => assertReleaseVersion('1.0.0-beta.1'));
  assert.doesNotThrow(() => assertReleaseTag('1.0.0-beta.1', 'v1.0.0-beta.1'));
});

test('rejects a tag/manifest mismatch', () => {
  assert.throws(
    () => assertReleaseTag('0.3.0', 'v0.4.0'),
    /must match v0\.3\.0/,
  );
  assert.throws(
    () => assertReleaseTag('1.0.0-beta.1', 'v1.0.0-beta.2'),
    /must match v1\.0\.0-beta\.1/,
  );
});

test('rejects invalid prerelease and version shapes', () => {
  for (const version of [
    '1.0.0-beta.01',
    '1.0.0-beta',
    '1.0.0-beta.1.2',
    '1.0.0-alpha.1',
    '1.0.0-BETA.1',
    '1.0.0-beta.-1',
    '1.0.0+build.1',
    '01.0.0',
    '1.0',
    '1.0.0.0',
    '',
  ]) {
    assert.throws(
      () => assertReleaseVersion(version),
      /SemVer release/,
      version,
    );
  }
});

test('rejects invalid OCI tags', () => {
  for (const tag of [
    '1.0.0-beta.1',
    'v01.0.0',
    'v1.0.0-beta.01',
    'v1.0.0+build',
    'v1.0.0-beta',
    'v1.0.0 beta',
    'v1.0.0/beta',
  ]) {
    assert.throws(
      () => assertReleaseTag('1.0.0-beta.1', tag),
      /OCI-compatible/,
      tag,
    );
  }
});

test('the CLI accepts the matching manifest tag and rejects a mismatch', () => {
  const matching = run([`v${rootVersion}`]);
  assert.equal(matching.status, 0, matching.stderr);

  const mismatch = run([rootVersion === '0.0.0' ? 'v0.0.1' : 'v0.0.0']);
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /must match v/);
});
