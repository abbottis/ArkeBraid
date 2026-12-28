import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import {
  assertProtectedMainCheck,
  assertProtectedMainRun,
  assertReleaseTag,
  assertReleaseVersion,
  assertTagPeelsToCommit,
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

// --- Deterministic synthetic proof of the protected main binding ----------

const COMMIT = 'a'.repeat(40);

const protectedRun = (overrides = {}) => ({
  path: '.github/workflows/ci.yml',
  event: 'push',
  head_branch: 'main',
  head_sha: COMMIT,
  status: 'completed',
  conclusion: 'success',
  check_suite_id: 7,
  ...overrides,
});

const baselineCheck = (overrides = {}) => ({
  name: 'baseline',
  app: { slug: 'github-actions' },
  status: 'completed',
  conclusion: 'success',
  check_suite: { id: 7 },
  ...overrides,
});

test('accepts exactly one protected main push run and its baseline check', () => {
  assert.equal(
    assertProtectedMainRun({ runs: [protectedRun()], sha: COMMIT }),
    7,
  );
  assert.doesNotThrow(() =>
    assertProtectedMainCheck({
      runs: [baselineCheck()],
      suiteId: 7,
      sha: COMMIT,
    }),
  );
});

test('rejects a missing, ambiguous, foreign or unsuccessful protected run', () => {
  for (const runs of [
    [],
    [protectedRun(), protectedRun({ check_suite_id: 8 })],
    [protectedRun({ event: 'pull_request' })],
    [protectedRun({ head_branch: 'feature' })],
    [protectedRun({ head_sha: 'b'.repeat(40) })],
    [protectedRun({ path: '.github/workflows/other.yml' })],
    [protectedRun({ status: 'in_progress' })],
    [protectedRun({ conclusion: 'failure' })],
    [protectedRun({ check_suite_id: 0 })],
  ]) {
    assert.throws(
      () => assertProtectedMainRun({ runs, sha: COMMIT }),
      /run|suite/,
      JSON.stringify(runs),
    );
  }
  assert.throws(
    () => assertProtectedMainRun({ runs: 'not-an-array', sha: COMMIT }),
    /not an array/,
  );
});

test('rejects a baseline check that is missing, duplicated, failed or foreign', () => {
  for (const [runs, suiteId] of [
    [[], 7],
    [[baselineCheck(), baselineCheck()], 7],
    [[baselineCheck({ conclusion: 'failure' })], 7],
    [[baselineCheck()], 8],
    [[baselineCheck({ app: { slug: 'other-app' } })], 7],
  ]) {
    assert.throws(
      () => assertProtectedMainCheck({ runs, suiteId, sha: COMMIT }),
      /check run|did not succeed|does not belong/,
    );
  }
  assert.throws(
    () =>
      assertProtectedMainCheck({
        runs: 'not-an-array',
        suiteId: 7,
        sha: COMMIT,
      }),
    /not an array/,
  );
});

test('requires the live tag to peel to the checked-out commit', () => {
  assert.doesNotThrow(() =>
    assertTagPeelsToCommit({
      tag: 'v1.0.0-beta.1',
      expectedSha: COMMIT,
      peeledSha: COMMIT,
    }),
  );
  assert.throws(
    () =>
      assertTagPeelsToCommit({
        tag: 'v1.0.0',
        expectedSha: COMMIT,
        peeledSha: 'b'.repeat(40),
      }),
    /does not peel/,
  );
  assert.throws(() =>
    assertTagPeelsToCommit({
      tag: 'v1.0.0',
      expectedSha: COMMIT,
      peeledSha: undefined,
    }),
  );
});

// --- Real CLI temp fixture for the aligned beta manifest ------------------

const NODE_VERSION = readFileSync(
  new URL('../.nvmrc', import.meta.url),
  'utf8',
).trim();

const writeManifest = (directory, version) => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'package.json'),
    `${JSON.stringify({ version }, null, 2)}\n`,
  );
};

const writeFixture = (root, version) => {
  writeFileSync(
    join(root, 'package.json'),
    `${JSON.stringify({ version, engines: { node: NODE_VERSION } }, null, 2)}\n`,
  );
  writeFileSync(join(root, '.nvmrc'), `${NODE_VERSION}\n`);
  writeFileSync(
    join(root, 'Dockerfile'),
    `FROM node:${NODE_VERSION}\nARG NODE_VERSION=${NODE_VERSION}\n`,
  );
  mkdirSync(join(root, 'scripts'), { recursive: true });
  copyFileSync(script, join(root, 'scripts', 'check-release-version.mjs'));
  writeManifest(join(root, 'adapters', 'mcp'), version);
  writeManifest(join(root, 'apps', 'server'), version);
  writeManifest(join(root, 'packages', 'contracts'), version);
};

const runIn = (cwd, args) =>
  spawnSync(
    process.execPath,
    [join(cwd, 'scripts', 'check-release-version.mjs'), ...args],
    { cwd, encoding: 'utf8' },
  );

test('the CLI enforces an aligned beta manifest and rejects drift and mismatch', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'arkebraid-release-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));

  writeFixture(fixture, '1.0.0-beta.1');
  const aligned = runIn(fixture, ['v1.0.0-beta.1']);
  assert.equal(aligned.status, 0, aligned.stderr);

  const stableTag = runIn(fixture, ['v1.0.0']);
  assert.notEqual(stableTag.status, 0);
  assert.match(stableTag.stderr, /must match v1\.0\.0-beta\.1/);

  const driftedTag = runIn(fixture, ['v2.0.0-beta.1']);
  assert.notEqual(driftedTag.status, 0);
  assert.match(driftedTag.stderr, /must match v1\.0\.0-beta\.1/);

  writeManifest(join(fixture, 'packages', 'contracts'), '1.0.0-beta.9');
  const workspaceDrift = runIn(fixture, ['v1.0.0-beta.1']);
  assert.notEqual(workspaceDrift.status, 0);
  assert.match(
    workspaceDrift.stderr,
    /packages\/contracts\/package\.json must use version 1\.0\.0-beta\.1/,
  );

  writeFixture(fixture, '0.3.0');
  const stable = runIn(fixture, ['v0.3.0']);
  assert.equal(stable.status, 0, stable.stderr);

  const stableMismatch = runIn(fixture, ['v0.0.1']);
  assert.notEqual(stableMismatch.status, 0);
  assert.match(stableMismatch.stderr, /must match v0\.3\.0/);
});
