import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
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
  assertAuthorisedBetaTag,
  assertAuthorisedReleaseTag,
  assertAuthorisedStableTag,
  assertReleaseAbsent,
  assertReleaseChannel,
  assertReleaseFinalisation,
  assertReleaseImageAbsent,
  assertReleaseNotes,
  assertReleasePushContext,
  assertPlatform,
  assertProtectedMainCheck,
  assertProtectedMainRun,
  assertPublishedReleaseManifest,
  assertReleaseImage,
  assertReleaseProvenanceStatement,
  assertReleaseSignatureBundle,
  assertReleaseSpdxAttestation,
  assertReleaseSpdxDocument,
  assertReleaseTag,
  assertReleaseVersion,
  assertResolvedDigest,
  assertRemoteTagRefs,
  assertSingleManifest,
  assertTagPeelsToCommit,
  assertBlobBytes,
  assertBlobRedirect,
  readBounded,
  remoteTagRefPatterns,
  releaseNotesPath,
  classifyReleaseRoute,
  classifyReleaseTag,
  classifyReleaseVersion,
  digestHex,
  requireDigest,
  requireHexSha,
  BLOB_MAX_BYTES,
  CANONICAL_IMAGE,
  CANONICAL_REPOSITORY,
  INTOTO_PAYLOAD_TYPE,
  INTOTO_STATEMENT_TYPE,
  OIDC_ISSUER,
  PRODUCT_NPM_SCOPE,
  PROVENANCE_PREDICATE,
  RELEASE_NOTES_DIRECTORY,
  RELEASE_WORKFLOW_PATH,
  SPDX_PREDICATE,
  WORKFLOW_BUILD_TYPE,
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
  copyFileSync(
    new URL('./qualification-guards.mjs', import.meta.url),
    join(root, 'scripts', 'qualification-guards.mjs'),
  );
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

test('the CLI fails before building when the reviewed notes packet is absent', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'arkebraid-notes-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));

  writeFixture(fixture, '1.0.0-beta.1');
  const notesIn = (cwd) =>
    spawnSync(
      process.execPath,
      [join(cwd, 'scripts', 'check-release-version.mjs'), 'release-notes'],
      {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
          GITHUB_REF_NAME: 'v1.0.0-beta.1',
        },
      },
    );

  const absent = notesIn(fixture);
  assert.notEqual(absent.status, 0);
  assert.match(
    absent.stderr,
    /are absent at docs\/releases\/v1\.0\.0-beta\.1\.md; this release is not prepared/,
  );

  mkdirSync(join(fixture, 'docs', 'releases'), { recursive: true });
  writeFileSync(
    join(fixture, 'docs', 'releases', 'v1.0.0-beta.1.md'),
    '# ArkeBraid v1.0.0-beta.1\n',
  );
  const present = notesIn(fixture);
  assert.equal(present.status, 0, present.stderr);
  assert.match(
    present.stdout,
    /PASS the reviewed release notes exist at docs\/releases\/v1\.0\.0-beta\.1\.md/,
  );
});

test('the CLI gates v1.0.1 on the aligned manifest and its own notes packet', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'arkebraid-v101-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));

  // The tree under test does not declare the patch version yet, so the tag is
  // rejected before anything is built.
  writeFixture(fixture, '1.0.0');
  const drift = runIn(fixture, ['v1.0.1']);
  assert.notEqual(drift.status, 0);
  assert.match(drift.stderr, /must match v1\.0\.0/);

  // The aligned patch manifest accepts its own tag and rejects the earlier one.
  writeFixture(fixture, '1.0.1');
  const aligned = runIn(fixture, ['v1.0.1']);
  assert.equal(aligned.status, 0, aligned.stderr);
  const earlierTag = runIn(fixture, ['v1.0.0']);
  assert.notEqual(earlierTag.status, 0);
  assert.match(earlierTag.stderr, /must match v1\.0\.1/);

  // A single drifted workspace manifest still blocks the patch tag.
  writeManifest(join(fixture, 'apps', 'server'), '1.0.0');
  const workspaceDrift = runIn(fixture, ['v1.0.1']);
  assert.notEqual(workspaceDrift.status, 0);
  assert.match(
    workspaceDrift.stderr,
    /apps\/server\/package\.json must use version 1\.0\.1/,
  );
  writeManifest(join(fixture, 'apps', 'server'), '1.0.1');

  const notesIn = (tag) =>
    spawnSync(
      process.execPath,
      [join(fixture, 'scripts', 'check-release-version.mjs'), 'release-notes'],
      {
        cwd: fixture,
        encoding: 'utf8',
        env: {
          ...process.env,
          GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
          GITHUB_REF_NAME: tag,
        },
      },
    );

  mkdirSync(join(fixture, 'docs', 'releases'), { recursive: true });
  // The earlier stable packet does not substitute for the patch packet.
  writeFileSync(
    join(fixture, 'docs', 'releases', 'v1.0.0.md'),
    '# ArkeBraid v1.0.0\n',
  );
  const substituted = notesIn('v1.0.1');
  assert.notEqual(substituted.status, 0);
  assert.match(
    substituted.stderr,
    /are absent at docs\/releases\/v1\.0\.1\.md; this release is not prepared/,
  );

  writeFileSync(
    join(fixture, 'docs', 'releases', 'v1.0.1.md'),
    '# ArkeBraid v1.0.1\n',
  );
  const present = notesIn('v1.0.1');
  assert.equal(present.status, 0, present.stderr);
  assert.match(
    present.stdout,
    /PASS the reviewed release notes exist at docs\/releases\/v1\.0\.1\.md/,
  );
});

// --- Offline matrix: beta routing, digest binding and sequencing ----------

const DIGEST = `sha256:${'c'.repeat(64)}`;
const OTHER_DIGEST = `sha256:${'d'.repeat(64)}`;

const OWNER = CANONICAL_REPOSITORY.split('/')[0].toLowerCase();
// The published workspace packages are scoped to the product name, not the
// GitHub owner, so the fixture pins the real scope as a literal: it must keep
// being accepted even if the exported constant ever changes.
const WORKSPACE_PURL = 'pkg:npm/%40arkebraid/server@1.0.0-beta.1';
const TAG = 'v1.0.0-beta.1';
const REF = `refs/tags/${TAG}`;
const REVISION = 'e'.repeat(40);
const TAG_OBJECT = '7'.repeat(40);

// The syft image inventory this repository actually produces: a CONTAINER root
// package carrying the image digest, plus the workspace, npm and deb packages.
const spdxDocument = (overrides = {}) => ({
  spdxVersion: 'SPDX-2.3',
  relationships: [
    { relationshipType: 'DESCRIBES', relatedSpdxElement: 'SPDXRef-Container' },
  ],
  packages: [
    {
      SPDXID: 'SPDXRef-Container',
      primaryPackagePurpose: 'CONTAINER',
      checksums: [{ algorithm: 'SHA256', checksumValue: 'c'.repeat(64) }],
      externalRefs: [
        {
          referenceType: 'purl',
          referenceLocator: `pkg:oci/arkebraid@${DIGEST}`,
        },
      ],
    },
    {
      SPDXID: 'SPDXRef-Application',
      externalRefs: [
        {
          referenceType: 'purl',
          referenceLocator: WORKSPACE_PURL,
        },
      ],
    },
    {
      SPDXID: 'SPDXRef-OperatingSystem',
      externalRefs: [
        { referenceType: 'purl', referenceLocator: 'pkg:deb/debian@12' },
      ],
    },
  ],
  ...overrides,
});

const signaturePayload = (overrides = {}) => [
  {
    critical: {
      type: 'https://sigstore.dev/cosign/sign/v1',
      image: { 'docker-manifest-digest': DIGEST },
      identity: { 'docker-reference': `${CANONICAL_IMAGE}@${DIGEST}` },
    },
    optional: { Issuer: OIDC_ISSUER },
    ...overrides,
  },
];

// The hydrated GitHub Actions SLSA v1 provenance predicate shape, as emitted by
// actions/attest@v4.2.2 for a tag push of the release workflow.
const provenancePredicate = (buildOverrides = {}) => ({
  buildDefinition: {
    buildType: WORKFLOW_BUILD_TYPE,
    externalParameters: {
      workflow: {
        path: RELEASE_WORKFLOW_PATH,
        ref: REF,
        repository: `https://github.com/${CANONICAL_REPOSITORY}`,
      },
    },
    internalParameters: {
      github: { event_name: 'push', runner_environment: 'github-hosted' },
    },
    resolvedDependencies: [
      {
        uri: `git+https://github.com/${CANONICAL_REPOSITORY}@${REF}`,
        digest: { gitCommit: REVISION },
      },
    ],
    ...buildOverrides,
  },
  runDetails: {
    builder: {
      id: `https://github.com/${CANONICAL_REPOSITORY}/${RELEASE_WORKFLOW_PATH}@${REF}`,
    },
  },
});

const statement = (overrides = {}) => ({
  _type: INTOTO_STATEMENT_TYPE,
  predicateType: PROVENANCE_PREDICATE,
  subject: [{ name: CANONICAL_IMAGE, digest: { sha256: 'c'.repeat(64) } }],
  ...overrides,
});

const bundleFor = (value, payloadType = INTOTO_PAYLOAD_TYPE) => [
  {
    attestation: {
      bundle: {
        dsseEnvelope: {
          payloadType,
          payload: Buffer.from(JSON.stringify(value)).toString('base64'),
        },
      },
    },
  },
];

const provenanceResult = (overrides = {}) =>
  bundleFor(
    statement({ predicate: provenancePredicate(), ...overrides.statement }),
    overrides.payloadType,
  );

const spdxAttestationResult = (overrides = {}) =>
  bundleFor(
    statement({
      predicateType: SPDX_PREDICATE,
      predicate: spdxDocument(),
      ...overrides.statement,
    }),
    overrides.payloadType,
  );

test('routes a release tag to stable, beta or undefined', () => {
  assert.equal(classifyReleaseTag('v0.3.0'), 'stable');
  assert.equal(classifyReleaseTag('v1.0.0-beta.1'), 'beta');
  assert.equal(classifyReleaseTag('v1.0.0-beta.10'), 'beta');
  assert.equal(classifyReleaseTag('v1.0.0-alpha.1'), undefined);
  assert.equal(classifyReleaseTag('1.0.0-beta.1'), undefined);
  assert.equal(classifyReleaseTag('v1.0.0-beta.01'), undefined);
  assert.equal(classifyReleaseTag(undefined), undefined);
});

test('scopes beta authority to the exact authorised tag and repository', () => {
  assert.doesNotThrow(() =>
    assertAuthorisedBetaTag({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0-beta.1',
    }),
  );
  for (const [repository, tag, pattern] of [
    ['example/other', 'v1.0.0-beta.1', /must be abbottis\/ArkeBraid/],
    [CANONICAL_REPOSITORY, 'v1.0.0-beta.2', /not authorised/],
    [CANONICAL_REPOSITORY, 'v2.0.0-beta.1', /not authorised/],
    [CANONICAL_REPOSITORY, 'v1.0.0', /X\.Y\.Z-beta\.N/],
    [CANONICAL_REPOSITORY, 'v1.0.0-alpha.1', /X\.Y\.Z-beta\.N/],
    [CANONICAL_REPOSITORY, 'v1.0.0-beta.01', /X\.Y\.Z-beta\.N/],
    [CANONICAL_REPOSITORY, undefined, /tag argument is required/],
  ]) {
    assert.throws(
      () => assertAuthorisedBetaTag({ repository, tag }),
      pattern,
      `${String(repository)} ${String(tag)}`,
    );
  }
});

test('scopes the modern release authority to the exact beta and stable tags', () => {
  assert.equal(
    assertAuthorisedReleaseTag({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0-beta.1',
    }),
    'beta',
  );
  assert.equal(
    assertAuthorisedReleaseTag({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0',
    }),
    'stable',
  );
  assert.equal(
    assertAuthorisedReleaseTag({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.1',
    }),
    'stable',
  );
  assert.doesNotThrow(() =>
    assertAuthorisedStableTag({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0',
    }),
  );
  assert.doesNotThrow(() =>
    assertAuthorisedStableTag({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.1',
    }),
  );
  for (const [repository, tag, pattern] of [
    ['example/other', 'v1.0.0', /must be abbottis\/ArkeBraid/],
    ['example/other', 'v1.0.1', /must be abbottis\/ArkeBraid/],
    [CANONICAL_REPOSITORY, 'v0.3.0', /does not use the verified release path/],
    [CANONICAL_REPOSITORY, 'v1.0.2', /does not use the verified release path/],
    [CANONICAL_REPOSITORY, 'v2.0.0', /does not use the verified release path/],
    [CANONICAL_REPOSITORY, 'v1.0.0-beta.2', /X\.Y\.Z release tag/],
    [CANONICAL_REPOSITORY, 'v1.0.0-alpha.1', /X\.Y\.Z release tag/],
    [CANONICAL_REPOSITORY, undefined, /tag argument is required/],
  ]) {
    assert.throws(
      () => assertAuthorisedStableTag({ repository, tag }),
      pattern,
      `${String(repository)} ${String(tag)}`,
    );
  }
});

test('routes only the exact authorised beta and stable tags to the modern path', () => {
  assert.deepEqual(
    classifyReleaseRoute({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0-beta.1',
    }),
    { modern: true, channel: 'beta' },
  );
  assert.deepEqual(
    classifyReleaseRoute({ repository: CANONICAL_REPOSITORY, tag: 'v1.0.0' }),
    { modern: true, channel: 'stable' },
  );
  assert.deepEqual(
    classifyReleaseRoute({ repository: CANONICAL_REPOSITORY, tag: 'v1.0.1' }),
    { modern: true, channel: 'stable' },
  );
  // Every other stable tag keeps the legacy path rather than the verified
  // build, sign, verify and finalise route. The tag adjacent to the newest
  // reviewed stable tag is still legacy.
  for (const tag of ['v0.3.0', 'v0.2.1', 'v2.0.0', 'v1.0.2', 'v1.1.0']) {
    assert.deepEqual(
      classifyReleaseRoute({ repository: CANONICAL_REPOSITORY, tag }),
      { modern: false, channel: 'legacy' },
      tag,
    );
  }
  // An unsupported beta tag fails closed instead of reaching the legacy
  // release, and a non-release tag is rejected outright.
  for (const [tag, pattern] of [
    ['v2.0.0-beta.2', /not authorised/],
    ['v1.0.0-beta.2', /not authorised/],
    ['v1.0.0-alpha.1', /not an X\.Y\.Z/],
    ['v1.0', /not an X\.Y\.Z/],
    ['1.0.0', /not an X\.Y\.Z/],
  ]) {
    assert.throws(
      () => classifyReleaseRoute({ repository: CANONICAL_REPOSITORY, tag }),
      pattern,
      tag,
    );
  }
});

test('keeps the legacy route for other stable tags in a noncanonical repository', () => {
  // A fork keeps the historical legacy behaviour: the configured repository is
  // accepted and the run pushes to that repository's own image. None of these
  // grants modern authority.
  for (const tag of ['v0.3.0', 'v0.4.0', 'v2.0.0', 'v1.0.2']) {
    assert.deepEqual(
      classifyReleaseRoute({ repository: 'example/other', tag }),
      { modern: false, channel: 'legacy' },
      tag,
    );
  }
  // The exact modern tags stay closed to the canonical repository, and a
  // non-release or unauthorised beta tag still fails closed in a fork.
  for (const [repository, tag, pattern] of [
    ['example/other', 'v1.0.0', /must be abbottis\/ArkeBraid/],
    ['example/other', 'v1.0.1', /must be abbottis\/ArkeBraid/],
    ['example/other', 'v1.0.0-beta.1', /must be abbottis\/ArkeBraid/],
    ['example/other', 'v2.0.0-beta.2', /must be abbottis\/ArkeBraid/],
    ['example/other', 'v1.0', /not an X\.Y\.Z/],
    ['example/other', '1.0.0', /not an X\.Y\.Z/],
  ]) {
    assert.throws(
      () => classifyReleaseRoute({ repository, tag }),
      pattern,
      `${String(repository)} ${String(tag)}`,
    );
  }
});

// --- The second exact authorised stable release: v1.0.1 ------------------
//
// The reviewed stable patch release is authorised as its own exact tag only.
// The guards below prove the same canonical-repository, channel, source, notes
// and digest binding the first stable release uses, and that neither the
// preceding nor the adjacent tag inherits that authority.

const V101 = 'v1.0.1';
const V101_REF = `refs/tags/${V101}`;
const V101_COMMIT = '3'.repeat(40);
const V101_TAG_OBJECT = '4'.repeat(40);

test('binds the v1.0.1 stable release to its exact tag, channel, source and notes', () => {
  assert.equal(
    assertAuthorisedReleaseTag({ repository: CANONICAL_REPOSITORY, tag: V101 }),
    'stable',
  );
  assert.doesNotThrow(() =>
    assertAuthorisedStableTag({ repository: CANONICAL_REPOSITORY, tag: V101 }),
  );
  // An unauthorised repository, the adjacent legacy stable tag and an unlisted
  // beta tag all stay closed.
  for (const [repository, tag, pattern] of [
    ['example/other', V101, /must be abbottis\/ArkeBraid/],
    [CANONICAL_REPOSITORY, 'v1.0.2', /does not use the verified release path/],
    [CANONICAL_REPOSITORY, 'v1.0.10', /does not use the verified release path/],
    [CANONICAL_REPOSITORY, 'v1.1.0', /does not use the verified release path/],
  ]) {
    assert.throws(
      () => assertAuthorisedStableTag({ repository, tag }),
      pattern,
      `${String(repository)} ${String(tag)}`,
    );
  }
  assert.throws(
    () =>
      assertAuthorisedBetaTag({ repository: CANONICAL_REPOSITORY, tag: V101 }),
    /X\.Y\.Z-beta\.N/,
  );
  assert.throws(
    () =>
      assertAuthorisedBetaTag({
        repository: CANONICAL_REPOSITORY,
        tag: 'v1.0.1-beta.1',
      }),
    /not authorised/,
  );

  assert.deepEqual(
    classifyReleaseRoute({ repository: CANONICAL_REPOSITORY, tag: V101 }),
    { modern: true, channel: 'stable' },
  );
  // A fork that publishes its own v1.0.1 never gains modern authority: the
  // modern route is closed to the canonical repository, so the run fails
  // closed rather than taking the legacy path.
  assert.throws(
    () => classifyReleaseRoute({ repository: 'example/other', tag: V101 }),
    /must be abbottis\/ArkeBraid/,
  );
  assert.throws(
    () =>
      classifyReleaseRoute({
        repository: CANONICAL_REPOSITORY,
        tag: 'v1.0.1-beta.1',
      }),
    /not authorised/,
  );

  const notesPath = `docs/releases/${V101}.md`;
  assert.equal(releaseNotesPath(V101), notesPath);
  assert.doesNotThrow(() =>
    assertReleaseNotes({ tag: V101, content: '# ArkeBraid v1.0.1\n' }),
  );
  assert.throws(
    () => assertReleaseNotes({ tag: V101, content: undefined }),
    /are absent at docs\/releases\/v1\.0\.1\.md; this release is not prepared/,
  );
  assert.throws(
    () => assertReleaseNotes({ tag: V101, content: 'x'.repeat(65537) }),
    /exceed 64 KiB/,
  );

  assert.doesNotThrow(() =>
    assertReleaseFinalisation({
      repository: CANONICAL_REPOSITORY,
      tag: V101,
      channel: 'stable',
      digest: DIGEST,
      verified: true,
    }),
  );
  for (const [override, pattern] of [
    [{ channel: 'beta' }, /does not match the stable tag/],
    [{ channel: 'latest' }, /is not authorised; refusing to finalise/],
    [{ channel: undefined }, /is not authorised; refusing to finalise/],
    [{ verified: false }, /must be verified before the release is created/],
    [{ verified: undefined }, /must be verified before the release is created/],
    [{ digest: 'sha256:short' }, /must be a lowercase sha256 digest/],
    [{ digest: undefined }, /must be a lowercase sha256 digest/],
    [{ repository: 'example/other' }, /must be abbottis\/ArkeBraid/],
    [{ tag: 'v1.0.2' }, /does not use the verified release path/],
  ]) {
    assert.throws(
      () =>
        assertReleaseFinalisation({
          repository: CANONICAL_REPOSITORY,
          tag: V101,
          channel: 'stable',
          digest: DIGEST,
          verified: true,
          ...override,
        }),
      pattern,
      JSON.stringify(override),
    );
  }

  // The digest that was signed and attested is the only acceptable one.
  assert.doesNotThrow(() =>
    assertResolvedDigest({ tag: V101, expected: DIGEST, resolved: [DIGEST] }),
  );
  assert.throws(
    () =>
      assertResolvedDigest({
        tag: V101,
        expected: DIGEST,
        resolved: [OTHER_DIGEST],
      }),
    /differs from the published digest/,
  );
  assert.throws(
    () => assertResolvedDigest({ tag: V101, expected: DIGEST, resolved: [] }),
    /Exactly one registry digest is required/,
  );
  // An existing v1.0.1 image is never overwritten.
  assert.throws(
    () => assertReleaseImageAbsent({ tag: V101, status: 200, digest: DIGEST }),
    /refusing to overwrite a published release image/,
  );
  assert.doesNotThrow(() =>
    assertReleaseImageAbsent({ tag: V101, status: 404 }),
  );
  assert.throws(
    () => assertReleaseImageAbsent({ tag: V101, status: 500 }),
    /failing closed/,
  );
});

test('binds a v1.0.1 push to its own tag ref, raw tag object and peeled commit', () => {
  const context = {
    repository: CANONICAL_REPOSITORY,
    event: 'push',
    ref: V101_REF,
    refName: V101,
    sha: V101_COMMIT,
    head: V101_COMMIT,
    rawTag: V101_TAG_OBJECT,
    peeledSha: V101_COMMIT,
    payload: { ref: V101_REF, after: V101_TAG_OBJECT, deleted: false },
  };
  assert.doesNotThrow(() => assertReleasePushContext(context));
  // Both accepted push payload values for the live annotated tag.
  assert.doesNotThrow(() =>
    assertReleasePushContext({
      ...context,
      payload: { ref: V101_REF, after: V101_COMMIT, deleted: false },
    }),
  );
  for (const [override, pattern] of [
    [{ repository: 'example/other' }, /must be abbottis\/ArkeBraid/],
    // A ref of the earlier stable tag does not authorize the new one.
    [{ ref: 'refs/tags/v1.0.0' }, /does not name the tag v1\.0\.1/],
    [{ refName: 'v1.0.2' }, /does not use the verified release path/],
    // The checked-out revision and the trusted run commit must agree exactly.
    [{ sha: 'f'.repeat(40) }, /does not equal the checked-out revision/],
    [
      { head: 'f'.repeat(40), peeledSha: 'f'.repeat(40) },
      /does not equal the checked-out revision/,
    ],
    // The live tag must peel to that commit, and both live objects must be real.
    [{ peeledSha: 'f'.repeat(40) }, /does not peel/],
    [{ peeledSha: undefined }, /must be 40 lowercase hexadecimal/],
    [{ rawTag: undefined }, /must be 40 lowercase hexadecimal/],
    [{ rawTag: 'v1.0.1' }, /must be 40 lowercase hexadecimal/],
    [
      { payload: { ref: V101_REF, after: 'f'.repeat(40), deleted: false } },
      /does not equal the trusted run commit/,
    ],
    [
      { payload: { ref: 'refs/tags/v1.0.0', after: V101_COMMIT } },
      /does not describe the trusted release tag/,
    ],
    [
      { payload: { ref: V101_REF, after: V101_COMMIT, deleted: true } },
      /deleted the release tag/,
    ],
    [{ payload: null }, /missing or malformed/],
    [{ payload: [] }, /missing or malformed/],
  ]) {
    assert.throws(
      () => assertReleasePushContext({ ...context, ...override }),
      pattern,
      JSON.stringify(override),
    );
  }
});

test('requires the registry to resolve the tag to exactly the published digest', () => {
  assert.doesNotThrow(() =>
    assertResolvedDigest({
      tag: 'v1.0.0-beta.1',
      expected: DIGEST,
      resolved: [DIGEST],
    }),
  );
  for (const [resolved, pattern] of [
    [[], /Exactly one registry digest/],
    [[DIGEST, OTHER_DIGEST], /Exactly one registry digest/],
    [[OTHER_DIGEST], /differs from the published digest/],
    [['not-a-digest'], /sha256 digest/],
    ['not-an-array', /Exactly one registry digest/],
  ]) {
    assert.throws(
      () =>
        assertResolvedDigest({
          tag: 'v1.0.0-beta.1',
          expected: DIGEST,
          resolved,
        }),
      pattern,
      JSON.stringify(resolved),
    );
  }
  assert.throws(
    () =>
      assertResolvedDigest({
        tag: 'v1.0.0-beta.1',
        expected: 'sha256:zz',
        resolved: [DIGEST],
      }),
    /sha256 digest/,
  );
});

test('refuses to overwrite an existing beta image and fails closed otherwise', () => {
  assert.doesNotThrow(() =>
    assertReleaseImageAbsent({ tag: 'v1.0.0-beta.1', status: 404 }),
  );
  assert.throws(
    () =>
      assertReleaseImageAbsent({
        tag: 'v1.0.0-beta.1',
        status: 200,
        digest: OTHER_DIGEST,
      }),
    /already exists at sha256:ddd/,
  );
  for (const status of [401, 403, 500, 503]) {
    assert.throws(
      () => assertReleaseImageAbsent({ tag: 'v1.0.0-beta.1', status }),
      /failing closed instead of treating it as absent/,
      String(status),
    );
  }
});

test('requires an explicit 404 release lookup and fails closed otherwise', () => {
  assert.doesNotThrow(() =>
    assertReleaseAbsent({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0',
      status: 404,
    }),
  );
  assert.throws(
    () =>
      assertReleaseAbsent({
        repository: CANONICAL_REPOSITORY,
        tag: 'v1.0.0',
        status: 200,
      }),
    /already exists in abbottis\/ArkeBraid, refusing to overwrite/,
  );
  // A network failure yields no status, and 403, 429 and every other answer is
  // never treated as absence.
  for (const status of [403, 429, 500, undefined, '404']) {
    assert.throws(
      () =>
        assertReleaseAbsent({
          repository: CANONICAL_REPOSITORY,
          tag: 'v1.0.0',
          status,
        }),
      /did not return 404 .* failing closed instead of treating it as absent/,
      String(status),
    );
  }
  // The modern route stays canonical-only and closed to legacy tags.
  assert.throws(
    () =>
      assertReleaseAbsent({
        repository: 'example/other',
        tag: 'v1.0.0',
        status: 404,
      }),
    /must be abbottis\/ArkeBraid/,
  );
  assert.throws(
    () =>
      assertReleaseAbsent({
        repository: CANONICAL_REPOSITORY,
        tag: 'v0.3.0',
        status: 404,
      }),
    /does not use the verified release path/,
  );
});

test('requires the verified release tag and its exact channel before finalising', () => {
  assert.doesNotThrow(() =>
    assertReleaseFinalisation({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0-beta.1',
      channel: 'beta',
      digest: DIGEST,
      verified: true,
    }),
  );
  assert.doesNotThrow(() =>
    assertReleaseFinalisation({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0',
      channel: 'stable',
      digest: DIGEST,
      verified: true,
    }),
  );
  assert.doesNotThrow(() =>
    assertReleaseFinalisation({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.1',
      channel: 'stable',
      digest: DIGEST,
      verified: true,
    }),
  );
  // The channel consumed by finalisation must be the one the route computed
  // for the tag; an unknown channel fails closed instead of publishing with the
  // wrong flags.
  for (const [tag, channel, pattern] of [
    ['v1.0.0-beta.1', 'stable', /does not match the beta tag/],
    ['v1.0.0', 'beta', /does not match the stable tag/],
    ['v1.0.1', 'beta', /does not match the stable tag/],
    ['v1.0.0', 'latest', /is not authorised; refusing to finalise/],
    ['v1.0.0', undefined, /is not authorised; refusing to finalise/],
  ]) {
    assert.throws(
      () =>
        assertReleaseFinalisation({
          repository: CANONICAL_REPOSITORY,
          tag,
          channel,
          digest: DIGEST,
          verified: true,
        }),
      pattern,
      `${tag} ${String(channel)}`,
    );
  }
  for (const verified of [false, undefined, 'true']) {
    assert.throws(
      () =>
        assertReleaseFinalisation({
          repository: CANONICAL_REPOSITORY,
          tag: 'v1.0.0-beta.1',
          channel: 'beta',
          digest: DIGEST,
          verified,
        }),
      /must be verified before the release is created/,
      String(verified),
    );
  }
  assert.throws(
    () =>
      assertReleaseFinalisation({
        repository: CANONICAL_REPOSITORY,
        tag: 'v2.0.0-beta.1',
        channel: 'beta',
        digest: DIGEST,
        verified: true,
      }),
    /not authorised/,
  );
  // A stable tag that is not the exact authorised release never reaches the
  // verified modern route.
  assert.throws(
    () =>
      assertReleaseFinalisation({
        repository: CANONICAL_REPOSITORY,
        tag: 'v0.3.0',
        channel: 'stable',
        digest: DIGEST,
        verified: true,
      }),
    /does not use the verified release path/,
  );
  assert.equal(assertReleaseChannel('beta'), 'beta');
  assert.equal(assertReleaseChannel('stable'), 'stable');
  for (const channel of ['latest', '', undefined, 1]) {
    assert.throws(
      () => assertReleaseChannel(channel),
      /is not authorised; refusing to finalise/,
      String(channel),
    );
  }
});

test('binds the SPDX document, the signature and the provenance to the digest', () => {
  assert.doesNotThrow(() => assertReleaseSpdxDocument(spdxDocument(), DIGEST));
  assert.throws(
    () => assertReleaseSpdxDocument(spdxDocument(), OTHER_DIGEST),
    /checksum does not equal/,
  );
  assert.throws(
    () =>
      assertReleaseSpdxDocument(spdxDocument({ relationships: [] }), DIGEST),
    /DESCRIBES relationships, not one/,
  );
  assert.throws(
    () =>
      assertReleaseSpdxDocument(
        spdxDocument({
          packages: [
            {
              SPDXID: 'SPDXRef-Container',
              primaryPackagePurpose: 'FILE',
              checksums: [
                { algorithm: 'SHA256', checksumValue: 'c'.repeat(64) },
              ],
            },
          ],
        }),
        DIGEST,
      ),
    /not a container package/,
  );
  assert.throws(
    () =>
      assertReleaseSpdxDocument(
        spdxDocument({
          packages: [
            {
              SPDXID: 'SPDXRef-Container',
              primaryPackagePurpose: 'CONTAINER',
              checksums: [
                { algorithm: 'SHA256', checksumValue: 'c'.repeat(64) },
              ],
              externalRefs: [
                {
                  referenceType: 'purl',
                  referenceLocator: 'pkg:oci/arkebraid@sha256:x',
                },
              ],
            },
          ],
        }),
        DIGEST,
      ),
    /real image inventory/,
  );

  assert.doesNotThrow(() =>
    assertReleaseSignatureBundle(signaturePayload(), DIGEST, CANONICAL_IMAGE),
  );
  assert.throws(
    () =>
      assertReleaseSignatureBundle(
        signaturePayload(),
        OTHER_DIGEST,
        CANONICAL_IMAGE,
      ),
    /does not bind the published digest and image/,
  );
  assert.throws(
    () =>
      assertReleaseSignatureBundle(
        signaturePayload(),
        DIGEST,
        'ghcr.io/example/other',
      ),
    /does not bind the published digest and image/,
  );
  assert.throws(
    () =>
      assertReleaseSignatureBundle(
        signaturePayload({ optional: { Issuer: 'https://example.invalid' } }),
        DIGEST,
        CANONICAL_IMAGE,
      ),
    /different OIDC issuer/,
  );
  assert.throws(
    () =>
      assertReleaseSignatureBundle(
        [
          {
            critical: {
              type: 'https://sigstore.dev/cosign/sign/v1',
              image: { 'docker-manifest-digest': DIGEST },
              identity: {
                'docker-reference': 'ghcr.io/example/other@sha256:x',
              },
            },
          },
        ],
        DIGEST,
        CANONICAL_IMAGE,
      ),
    /does not bind the published digest and image/,
  );

  const provenance = {
    result: provenanceResult(),
    digest: DIGEST,
    image: CANONICAL_IMAGE,
    ref: REF,
    commit: REVISION,
  };
  assert.doesNotThrow(() => assertReleaseProvenanceStatement(provenance));
  assert.throws(
    () =>
      assertReleaseProvenanceStatement({
        ...provenance,
        result: provenanceResult({
          statement: { predicateType: SPDX_PREDICATE },
        }),
      }),
    /unexpected predicate/,
  );
  assert.throws(
    () =>
      assertReleaseProvenanceStatement({
        ...provenance,
        result: provenanceResult({
          statement: {
            subject: [
              { name: CANONICAL_IMAGE, digest: { sha256: 'd'.repeat(64) } },
            ],
          },
        }),
      }),
    /subject does not bind the published digest/,
  );
  assert.throws(
    () =>
      assertReleaseProvenanceStatement({
        ...provenance,
        result: provenanceResult({
          statement: {
            subject: [
              { name: CANONICAL_IMAGE, digest: { sha256: 'c'.repeat(64) } },
              { name: CANONICAL_IMAGE, digest: { sha256: 'c'.repeat(64) } },
            ],
          },
        }),
      }),
    /exactly one subject/,
  );
  // The provenance must name the published image, not merely carry its digest.
  assert.throws(
    () =>
      assertReleaseProvenanceStatement({
        ...provenance,
        result: provenanceResult({
          statement: {
            subject: [
              {
                name: 'ghcr.io/example/other',
                digest: { sha256: 'c'.repeat(64) },
              },
            ],
          },
        }),
      }),
    /not the published image/,
  );
  for (const [override, expected] of [
    [
      {
        externalParameters: {
          workflow: {
            path: '.github/workflows/ci.yml',
            ref: REF,
            repository: `https://github.com/${CANONICAL_REPOSITORY}`,
          },
        },
      },
      /not \.github\/workflows\/release\.yml/,
    ],
    [
      {
        externalParameters: {
          workflow: {
            path: RELEASE_WORKFLOW_PATH,
            ref: 'refs/heads/main',
            repository: `https://github.com/${CANONICAL_REPOSITORY}`,
          },
        },
      },
      /was produced for refs\/heads\/main/,
    ],
    [
      {
        externalParameters: {
          workflow: {
            path: RELEASE_WORKFLOW_PATH,
            ref: REF,
            repository: 'https://github.com/example/other',
          },
        },
      },
      /was produced for https:\/\/github\.com\/example\/other/,
    ],
    [
      {
        internalParameters: {
          github: {
            event_name: 'workflow_dispatch',
            runner_environment: 'github-hosted',
          },
        },
      },
      /event/,
    ],
    [
      {
        internalParameters: {
          github: { event_name: 'push', runner_environment: 'self-hosted' },
        },
      },
      /runner environment/,
    ],
    [
      {
        resolvedDependencies: [
          {
            uri: `git+https://github.com/${CANONICAL_REPOSITORY}@${REF}`,
            digest: { gitCommit: 'f'.repeat(40) },
          },
        ],
      },
      /not the published commit/,
    ],
    [{ resolvedDependencies: [] }, /no resolved dependency/],
  ]) {
    const predicate = provenancePredicate(override);
    assert.throws(
      () =>
        assertReleaseProvenanceStatement({
          ...provenance,
          result: bundleFor(statement({ predicate })),
        }),
      expected,
      JSON.stringify(override),
    );
  }
  const noBuilder = provenancePredicate();
  assert.throws(
    () =>
      assertReleaseProvenanceStatement({
        ...provenance,
        result: bundleFor(
          statement({
            predicate: {
              ...noBuilder,
              runDetails: {
                builder: { id: 'https://github.com/example/x@refs/heads/main' },
              },
            },
          }),
        ),
      }),
    /provenance builder is/,
  );
  assert.throws(
    () =>
      assertReleaseProvenanceStatement({
        ...provenance,
        result: bundleFor(
          statement({ predicate: provenancePredicate() }),
          'application/json',
        ),
      }),
    /unexpected DSSE payload type/,
  );
  assert.throws(
    () =>
      assertReleaseProvenanceStatement({
        ...provenance,
        result: bundleFor(
          statement({
            _type: 'https://in-toto.io/Statement/v0.1',
            predicate: provenancePredicate(),
          }),
        ),
      }),
    /unexpected statement type/,
  );
  assert.throws(
    () =>
      assertReleaseProvenanceStatement({
        ...provenance,
        result: [{ attestation: {} }],
      }),
    /no hydrated bundle/,
  );

  // The SPDX SBOM attestation is validated independently of the provenance.
  assert.doesNotThrow(() =>
    assertReleaseSpdxAttestation({
      result: spdxAttestationResult(),
      digest: DIGEST,
      image: CANONICAL_IMAGE,
    }),
  );
  assert.throws(
    () =>
      assertReleaseSpdxAttestation({
        result: spdxAttestationResult(),
        digest: OTHER_DIGEST,
        image: CANONICAL_IMAGE,
      }),
    /subject does not bind the published digest/,
  );
  assert.throws(
    () =>
      assertReleaseSpdxAttestation({
        result: spdxAttestationResult(),
        digest: DIGEST,
        image: 'ghcr.io/example/other',
      }),
    /must be ghcr\.io\/abbottis\/arkebraid/,
  );
  assert.throws(
    () =>
      assertReleaseSpdxAttestation({
        result: spdxAttestationResult({
          statement: {
            subject: [
              {
                name: 'ghcr.io/example/other',
                digest: { sha256: 'c'.repeat(64) },
              },
            ],
          },
        }),
        digest: DIGEST,
        image: CANONICAL_IMAGE,
      }),
    /not the published image/,
  );
  assert.throws(
    () =>
      assertReleaseSpdxAttestation({
        result: spdxAttestationResult({
          statement: { predicateType: PROVENANCE_PREDICATE },
        }),
        digest: DIGEST,
        image: CANONICAL_IMAGE,
      }),
    /unexpected predicate/,
  );
  assert.throws(
    () =>
      assertReleaseSpdxAttestation({
        result: spdxAttestationResult({
          statement: { predicate: spdxDocument({ spdxVersion: 'SPDX-2.2' }) },
        }),
        digest: DIGEST,
        image: CANONICAL_IMAGE,
      }),
    /not SPDX-2.3/,
  );
});

// The genuine archived Syft inventory of an actually published image is kept as
// separate private evidence and is deliberately not referenced from this file,
// so this suite runs unchanged in clean public CI. The fixture above pins the
// same real product scope as a literal instead.
const withWorkspacePurl = (locator) =>
  spdxDocument({
    packages: spdxDocument().packages.map((entry) => ({
      ...entry,
      externalRefs: entry.externalRefs?.map((reference) =>
        reference.referenceLocator === WORKSPACE_PURL
          ? { ...reference, referenceLocator: locator }
          : reference,
      ),
    })),
  });

test('rejects an inventory whose workspace package uses another namespace', () => {
  // The GitHub owner scope is the exact substitution the earlier derivation
  // produced, so this is the regression for deriving the scope from the slug.
  assert.throws(
    () =>
      assertReleaseSpdxDocument(
        withWorkspacePurl(`pkg:npm/%40${OWNER}/server@1.0.0-beta.1`),
        DIGEST,
      ),
    new RegExp(`no ${PRODUCT_NPM_SCOPE.replace('/', '\\/')} workspace package`),
  );
  // An unrelated project's namespace is not this repository's application.
  assert.throws(
    () =>
      assertReleaseSpdxDocument(
        withWorkspacePurl('pkg:npm/%40someone-else/server@1.0.0-beta.1'),
        DIGEST,
      ),
    new RegExp(`no ${PRODUCT_NPM_SCOPE.replace('/', '\\/')} workspace package`),
  );
});

test('rejects a synthetic inventory that names no product workspace package', () => {
  // Swap the product workspace package for an unrelated npm dependency, so the
  // inventory still has npm and deb packages and only the product-scope
  // requirement can fail.
  const withoutProduct = spdxDocument({
    packages: spdxDocument().packages.map((entry) => ({
      ...entry,
      externalRefs: entry.externalRefs?.map((reference) =>
        reference.referenceLocator === WORKSPACE_PURL
          ? { ...reference, referenceLocator: 'pkg:npm/zod@4.6.7' }
          : reference,
      ),
    })),
  });
  assert.throws(
    () => assertReleaseSpdxDocument(withoutProduct, DIGEST),
    new RegExp(`no ${PRODUCT_NPM_SCOPE.replace('/', '\\/')} workspace package`),
  );
});

test('verifies raw image configuration bytes against the descriptor digest', () => {
  const config = Buffer.from('{"os":"linux"}');
  const digest = `sha256:${createHash('sha256').update(config).digest('hex')}`;
  assert.equal(
    assertBlobBytes(config, digest).toString('utf8'),
    '{"os":"linux"}',
  );

  // A body that does not hash to the requested descriptor digest is rejected
  // before anything parses it.
  assert.throws(
    () => assertBlobBytes(Buffer.from('{"os":"windows"}'), digest),
    /bytes hash to sha256:[0-9a-f]{64}, not the requested digest/,
  );
  assert.throws(
    () => assertBlobBytes(config, `sha256:${'0'.repeat(64)}`),
    /not the requested digest/,
  );
  assert.throws(
    () => assertBlobBytes(Buffer.alloc(BLOB_MAX_BYTES + 1), digest),
    /larger than the \d+-byte limit/,
  );
  assert.throws(
    () => assertBlobBytes(config, 'not-a-digest'),
    /must be a lowercase sha256 digest/,
  );
});

test('follows only HTTPS registry redirects and never carries the credential', () => {
  const current = 'https://ghcr.io/v2/abbottis/arkebraid/blobs/sha256:abc';
  assert.deepEqual(
    assertBlobRedirect({ location: '/v2/other/blobs/sha256:abc', current }),
    { url: 'https://ghcr.io/v2/other/blobs/sha256:abc', crossOrigin: false },
  );
  const cross = assertBlobRedirect({
    location: 'https://cdn.example.net/blob',
    current,
  });
  assert.equal(cross.crossOrigin, true);
  assert.equal(cross.url, 'https://cdn.example.net/blob');
  assert.throws(
    () => assertBlobRedirect({ location: 'http://ghcr.io/v2/x', current }),
    /non-HTTPS origin http:\/\/ghcr\.io/,
  );
  assert.throws(
    () => assertBlobRedirect({ location: null, current }),
    /redirected without a location/,
  );
  assert.throws(
    () => assertBlobRedirect({ location: '', current }),
    /redirected without a location/,
  );
  // A redirect target may carry a signed query, so only the origin is ever
  // reported.
  assert.throws(
    () =>
      assertBlobRedirect({ location: 'http://ghcr.io/x?sig=secret', current }),
    /^Error: The registry redirected to the non-HTTPS origin http:\/\/ghcr\.io; failing closed\.$/,
  );
});

test('enforces the configuration size bound while streaming', async () => {
  const chunk = new Uint8Array(1024 * 1024);

  // No Content-Length: the bound must still trip mid-stream, before the whole
  // body is accumulated.
  const streamed = new Response(
    new ReadableStream({
      start(controller) {
        for (
          let index = 0;
          index < BLOB_MAX_BYTES / chunk.length + 2;
          index += 1
        ) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    }),
    { headers: {} },
  );
  assert.equal(streamed.headers.get('content-length'), null);
  await assert.rejects(
    () => readBounded(streamed, DIGEST),
    /exceeds the \d+-byte limit while streaming/,
  );

  // A lying declared length is rejected before the body is read at all.
  const declared = new Response(new Uint8Array(0), {
    headers: { 'content-length': String(BLOB_MAX_BYTES + 1) },
  });
  await assert.rejects(
    () => readBounded(declared, DIGEST),
    /declared \d+ bytes/,
  );

  // A body inside the bound still comes back whole.
  const small = new Response(new Uint8Array([1, 2, 3]), { headers: {} });
  assert.deepEqual([...(await readBounded(small, DIGEST))], [1, 2, 3]);
});

test('binds the trusted push event to the checked-out revision and live tag', () => {
  const context = {
    repository: CANONICAL_REPOSITORY,
    event: 'push',
    ref: REF,
    refName: TAG,
    sha: REVISION,
    payload: { ref: REF, after: REVISION, deleted: false },
    head: REVISION,
    rawTag: TAG_OBJECT,
    peeledSha: REVISION,
  };
  assert.doesNotThrow(() => assertReleasePushContext(context));
  for (const [override, expected] of [
    [{ repository: 'example/other' }, /must be abbottis\/ArkeBraid/],
    [{ event: 'workflow_dispatch' }, /push event/],
    [{ ref: 'refs/heads/main' }, /does not name the tag/],
    [{ refName: 'v2.0.0-beta.1' }, /not authorised/],
    [{ refName: 'v0.3.0' }, /does not use the verified release path/],
    [{ sha: 'f'.repeat(40) }, /does not equal the checked-out revision/],
    [
      { head: 'f'.repeat(40), peeledSha: 'f'.repeat(40) },
      /does not equal the checked-out revision/,
    ],
    [{ peeledSha: 'f'.repeat(40) }, /does not peel/],
    [{ peeledSha: undefined }, /must be 40 lowercase hexadecimal/],
    [{ rawTag: undefined }, /must be 40 lowercase hexadecimal/],
    [{ rawTag: 'not-a-sha' }, /must be 40 lowercase hexadecimal/],
    [{ payload: null }, /missing or malformed/],
    [{ payload: [] }, /missing or malformed/],
    [
      { payload: { ref: 'refs/tags/other', after: REVISION } },
      /does not describe the trusted release tag/,
    ],
    [
      { payload: { ref: REF, after: 'f'.repeat(40) } },
      /does not equal the trusted run commit/,
    ],
    [
      { payload: { ref: REF, after: REVISION, deleted: true } },
      /deleted the release tag/,
    ],
  ]) {
    assert.throws(
      () => assertReleasePushContext({ ...context, ...override }),
      expected,
      JSON.stringify(override),
    );
  }
});

// The exact reply `git ls-remote origin refs/tags/v1.0.0-beta.1
// 'refs/tags/v1.0.0-beta.1^{}'` produced for the live annotated beta tag, and
// the single-line shape of the live lightweight tag `schema-15-test-baseline`.
const ANNOTATED_LISTING =
  '75302992be998af045110eb59660ae1acc5934bb\trefs/tags/v1.0.0-beta.1\n' +
  '24fd1b3b14c86ac9681397ae06f74ce9a6dd5a23\trefs/tags/v1.0.0-beta.1^{}\n';
const LIGHTWEIGHT_LISTING =
  'd86d5e291732d61c96bffb624153250ce0605dc9\trefs/tags/schema-15-test-baseline\n';

test('parses the exact live annotated and lightweight remote tag replies', () => {
  assert.deepEqual(remoteTagRefPatterns('v1.0.0-beta.1'), [
    'refs/tags/v1.0.0-beta.1',
    'refs/tags/v1.0.0-beta.1^{}',
  ]);
  assert.throws(
    () => remoteTagRefPatterns(''),
    /A release tag argument is required/,
  );

  assert.deepEqual(
    assertRemoteTagRefs({ tag: 'v1.0.0-beta.1', listing: ANNOTATED_LISTING }),
    {
      raw: '75302992be998af045110eb59660ae1acc5934bb',
      peeled: '24fd1b3b14c86ac9681397ae06f74ce9a6dd5a23',
      commit: '24fd1b3b14c86ac9681397ae06f74ce9a6dd5a23',
    },
  );
  // A lightweight tag has no peeled ref, so the bare raw ref is the commit.
  assert.deepEqual(
    assertRemoteTagRefs({
      tag: 'schema-15-test-baseline',
      listing: LIGHTWEIGHT_LISTING,
    }),
    {
      raw: 'd86d5e291732d61c96bffb624153250ce0605dc9',
      peeled: undefined,
      commit: 'd86d5e291732d61c96bffb624153250ce0605dc9',
    },
  );

  for (const [listing, expected] of [
    [undefined, /did not report the tag/],
    ['', /did not report the tag/],
    ['   \n', /did not report the tag/],
    ['75302992be998af045110eb59660ae1acc5934bb\n', /is malformed/],
    [
      '75302992be998af045110eb59660ae1acc5934bb refs/tags/v1.0.0-beta.1 extra\n',
      /is malformed/,
    ],
    ['not-hex\trefs/tags/v1.0.0-beta.1\n', /malformed object id/],
    [
      `${'7'.repeat(40)}\trefs/tags/other\n`,
      /reported the unexpected ref refs\/tags\/other/,
    ],
    [
      ANNOTATED_LISTING + ANNOTATED_LISTING.split('\n')[0] + '\n',
      /reported refs\/tags\/v1\.0\.0-beta\.1 more than once/,
    ],
    [
      `24fd1b3b14c86ac9681397ae06f74ce9a6dd5a23\trefs/tags/v1.0.0-beta.1^{}\n`,
      /did not report the raw tag ref refs\/tags\/v1\.0\.0-beta\.1/,
    ],
    [
      `${'7'.repeat(40)}\trefs/tags/v1.0.0-beta.1\n` +
        `${'7'.repeat(40)}\trefs/tags/v1.0.0-beta.1^{}\n`,
      /as the same object/,
    ],
  ]) {
    assert.throws(
      () => assertRemoteTagRefs({ tag: 'v1.0.0-beta.1', listing }),
      expected,
      JSON.stringify(listing),
    );
  }
});

// Both payload shapes a real annotated-tag push can carry: the tag object the
// push created, or the commit it peels to. A payload naming anything else stays
// closed even when it is a syntactically valid object id.
test('binds an annotated-tag push payload to the live tag object or its commit', () => {
  const context = {
    repository: CANONICAL_REPOSITORY,
    event: 'push',
    ref: REF,
    refName: TAG,
    sha: '24fd1b3b14c86ac9681397ae06f74ce9a6dd5a23',
    head: '24fd1b3b14c86ac9681397ae06f74ce9a6dd5a23',
    rawTag: '75302992be998af045110eb59660ae1acc5934bb',
    peeledSha: '24fd1b3b14c86ac9681397ae06f74ce9a6dd5a23',
  };
  assert.doesNotThrow(() =>
    assertReleasePushContext({
      ...context,
      payload: { ref: REF, after: context.rawTag, deleted: false },
    }),
  );
  assert.doesNotThrow(() =>
    assertReleasePushContext({
      ...context,
      payload: { ref: REF, after: context.peeledSha, deleted: false },
    }),
  );
  // A lightweight push records the commit itself in both fields.
  assert.doesNotThrow(() =>
    assertReleasePushContext({
      ...context,
      rawTag: context.peeledSha,
      payload: { ref: REF, after: context.peeledSha, deleted: false },
    }),
  );
  for (const [after, expected] of [
    ['f'.repeat(40), /does not equal the trusted run commit/],
    [
      '75302992be998af045110eb59660ae1acc5934bc',
      /does not equal the trusted run commit/,
    ],
    [undefined, /does not equal the trusted run commit/],
    [null, /does not equal the trusted run commit/],
    [
      '75302992be998af045110eb59660ae1acc5934bb\n',
      /does not equal the trusted run commit/,
    ],
  ]) {
    assert.throws(
      () =>
        assertReleasePushContext({
          ...context,
          payload: { ref: REF, after, deleted: false },
        }),
      expected,
      String(after),
    );
  }
  // A wrong peeled commit is rejected before the payload is even considered.
  assert.throws(
    () =>
      assertReleasePushContext({
        ...context,
        peeledSha: 'f'.repeat(40),
        payload: { ref: REF, after: context.rawTag, deleted: false },
      }),
    /does not peel/,
  );
  // An earlier run of the same tag: the trusted run commit, the checkout and the
  // recorded tag object are all from that run, while the live tag now peels to a
  // newer commit. The payload's raw field is stale, and the peel check rejects
  // the run before the payload is considered.
  const earlierRun = {
    ...context,
    sha: 'a'.repeat(40),
    head: 'a'.repeat(40),
    rawTag: 'b'.repeat(40),
    peeledSha: context.peeledSha,
    payload: { ref: REF, after: 'b'.repeat(40), deleted: false },
  };
  assert.throws(() => assertReleasePushContext(earlierRun), /does not peel/);
  // The same earlier run is still rejected when the trusted commit no longer
  // equals the checkout, so neither half can be replayed on its own.
  assert.throws(
    () =>
      assertReleasePushContext({
        ...earlierRun,
        head: context.peeledSha,
        peeledSha: context.peeledSha,
      }),
    /does not equal the checked-out revision/,
  );
  // The live remote refs are resolved lazily and only when the caller supplies
  // neither, and a remote that cannot be resolved fails closed instead of
  // defaulting to the payload value.
  assert.doesNotThrow(() =>
    assertReleasePushContext({
      ...context,
      rawTag: undefined,
      peeledSha: undefined,
      payload: { ref: REF, after: context.rawTag, deleted: false },
      resolveRemoteTag: () => ({
        raw: context.rawTag,
        commit: context.peeledSha,
      }),
    }),
  );
  assert.throws(
    () =>
      assertReleasePushContext({
        ...context,
        rawTag: undefined,
        peeledSha: undefined,
        resolveRemoteTag: () => ({
          raw: 'f'.repeat(40),
          commit: 'f'.repeat(40),
        }),
      }),
    /does not peel/,
  );
  assert.throws(
    () =>
      assertReleasePushContext({
        ...context,
        rawTag: undefined,
        peeledSha: undefined,
        resolveRemoteTag: undefined,
      }),
    /live remote tag refs are required/,
  );
});

// The published manifest for an OCI-compatible beta tag: a single-platform
// image manifest with the source revision and version labels of this run.
const publishedManifest = (overrides = {}) => ({
  schemaVersion: 2,
  mediaType: 'application/vnd.oci.image.manifest.v1+json',
  config: {
    mediaType: 'application/vnd.oci.image.config.v1+json',
    digest: 'sha256:' + 'a'.repeat(64),
  },
  layers: [],
  ...overrides,
});

const imageConfig = (overrides = {}) => ({
  os: 'linux',
  architecture: 'amd64',
  config: {
    Labels: {
      'org.opencontainers.image.revision': REVISION,
      'org.opencontainers.image.version': '1.0.0-beta.1',
    },
  },
  ...overrides,
});

test('requires the published beta manifest to be the tested single platform', () => {
  const manifest = {
    manifest: publishedManifest(),
    config: imageConfig(),
    digest: DIGEST,
    revision: REVISION,
    version: '1.0.0-beta.1',
    tag: TAG,
  };
  assert.doesNotThrow(() => assertPublishedReleaseManifest(manifest));
  for (const [override, expected] of [
    [
      {
        manifest: publishedManifest({
          mediaType: 'application/vnd.oci.image.index.v1+json',
        }),
      },
      /multi-platform index/,
    ],
    [
      {
        manifest: publishedManifest({
          mediaType:
            'application/vnd.docker.distribution.manifest.list.v2+json',
        }),
      },
      /multi-platform index/,
    ],
    [
      {
        manifest: publishedManifest({
          mediaType: 'application/vnd.unknown.v1+json',
        }),
      },
      /unexpected manifest media type/,
    ],
    [{ manifest: publishedManifest({ config: {} }) }, /no image configuration/],
    [{ config: '{not json' }, /is not JSON/],
    [
      { config: imageConfig({ os: 'linux', architecture: 'arm64' }) },
      /not linux\/amd64/,
    ],
    [
      {
        config: imageConfig({
          config: {
            Labels: { 'org.opencontainers.image.revision': 'f'.repeat(40) },
          },
        }),
      },
      /image revision/,
    ],
    [
      {
        config: imageConfig({
          config: {
            Labels: {
              'org.opencontainers.image.revision': REVISION,
              'org.opencontainers.image.version': '1.0.0',
            },
          },
        }),
      },
      /image version/,
    ],
    [{ version: '9.9.9' }, /does not match the tag/],
    [{ digest: 'sha256:short' }, /sha256 digest/],
    [{ revision: 'nope' }, /40 lowercase hexadecimal/],
  ]) {
    assert.throws(
      () => assertPublishedReleaseManifest({ ...manifest, ...override }),
      expected,
      JSON.stringify(override),
    );
  }
  assert.doesNotThrow(() =>
    assertSingleManifest('application/vnd.oci.image.manifest.v1+json'),
  );
  assert.throws(
    () => assertSingleManifest('application/vnd.oci.image.index.v1+json'),
    /multi-platform index/,
  );
  assert.doesNotThrow(() =>
    assertPlatform({ os: 'linux', architecture: 'amd64' }),
  );
  assert.throws(
    () => assertPlatform({ os: 'linux', architecture: 'arm64' }),
    /not linux\/amd64/,
  );
  assert.throws(
    () => assertReleaseImage('ghcr.io/example/other'),
    /must be ghcr\.io\/abbottis\/arkebraid/,
  );
});

test('requires the reviewed release notes packet for the exact release tag', () => {
  assert.equal(releaseNotesPath(TAG), `${RELEASE_NOTES_DIRECTORY}/${TAG}.md`);
  assert.equal(
    releaseNotesPath('v1.0.0'),
    `${RELEASE_NOTES_DIRECTORY}/v1.0.0.md`,
  );
  assert.equal(
    releaseNotesPath('v1.0.1'),
    `${RELEASE_NOTES_DIRECTORY}/v1.0.1.md`,
  );
  assert.throws(
    () => releaseNotesPath('v1.0.2'),
    /does not use the verified release path/,
  );
  assert.throws(() => releaseNotesPath('v2.0.0-beta.1'), /not authorised/);
  assert.throws(
    () => releaseNotesPath('v0.3.0'),
    /does not use the verified release path/,
  );
  assert.doesNotThrow(() =>
    assertReleaseNotes({ tag: TAG, content: '# ArkeBraid v1.0.0-beta.1\n' }),
  );
  assert.doesNotThrow(() =>
    assertReleaseNotes({ tag: 'v1.0.0', content: '# ArkeBraid v1.0.0\n' }),
  );
  assert.doesNotThrow(() =>
    assertReleaseNotes({ tag: 'v1.0.1', content: '# ArkeBraid v1.0.1\n' }),
  );
  for (const content of [undefined, '', '   \n', 42]) {
    assert.throws(
      () => assertReleaseNotes({ tag: TAG, content }),
      /are absent at docs\/releases\/v1\.0\.0-beta\.1\.md; this release is not prepared/,
      String(content),
    );
  }
  assert.throws(
    () => assertReleaseNotes({ tag: TAG, content: 'x'.repeat(65537) }),
    /exceed 64 KiB/,
  );
});

test('validates digest shape and hex extraction', () => {
  assert.equal(digestHex(DIGEST), 'c'.repeat(64));
  assert.doesNotThrow(() => requireDigest(DIGEST, 'digest'));
  assert.doesNotThrow(() => requireHexSha(REVISION, 'revision'));
  assert.throws(
    () => requireHexSha('nope', 'revision'),
    /40 lowercase hexadecimal/,
  );
  for (const value of [
    'sha256:abc',
    `sha256:${'C'.repeat(64)}`,
    'sha512:' + 'c'.repeat(128),
    undefined,
    42,
  ]) {
    assert.throws(
      () => requireDigest(value, 'digest'),
      /sha256 digest/,
      String(value),
    );
  }
});

test('the CLI fails closed for unauthorised, unverified or malformed release modes', () => {
  const runWith = (args, env) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });

  const unauthorised = runWith(['release-authority'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
    GITHUB_REF_NAME: 'v2.0.0-beta.1',
    GITHUB_SHA: 'a'.repeat(40),
  });
  assert.notEqual(unauthorised.status, 0);
  assert.match(unauthorised.stderr, /not authorised/);

  const foreign = runWith(['release-authority'], {
    GITHUB_REPOSITORY: 'example/other',
    GITHUB_REF_NAME: 'v1.0.0-beta.1',
    GITHUB_SHA: 'a'.repeat(40),
  });
  assert.notEqual(foreign.status, 0);
  assert.match(foreign.stderr, /must be abbottis\/ArkeBraid/);

  const unverified = runWith(
    [
      'release-finalisation',
      '--channel',
      'beta',
      '--digest',
      DIGEST,
      '--verified',
      'false',
    ],
    {
      GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
      GITHUB_REF_NAME: 'v1.0.0-beta.1',
    },
  );
  assert.notEqual(unverified.status, 0);
  assert.match(
    unverified.stderr,
    /must be verified before the release is created/,
  );

  const missingFlag = runWith(['release-image'], {});
  assert.notEqual(missingFlag.status, 0);
  assert.match(missingFlag.stderr, /--tag flag is required/);

  const malformed = runWith(
    [
      'release-finalisation',
      '--channel',
      'beta',
      '--digest',
      'sha256:zz',
      '--verified',
      'true',
    ],
    {
      GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
      GITHUB_REF_NAME: 'v1.0.0-beta.1',
    },
  );
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /sha256 digest/);

  const noChannel = runWith(
    ['release-finalisation', '--digest', DIGEST, '--verified', 'true'],
    {
      GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
      GITHUB_REF_NAME: 'v1.0.0',
    },
  );
  assert.notEqual(noChannel.status, 0);
  assert.match(noChannel.stderr, /--channel flag is required/);

  // The prepared beta path fails closed before any build or push when the
  // trusted push context is absent.
  const prepare = runWith(['release-prepare'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
    GITHUB_REF_NAME: 'v1.0.0-beta.1',
    GITHUB_SHA: 'a'.repeat(40),
  });
  assert.notEqual(prepare.status, 0);
  assert.match(prepare.stderr, /must be triggered by a push event/);

  const push = runWith(['release-push'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
    GITHUB_REF_NAME: 'v1.0.0-beta.1',
    GITHUB_SHA: 'a'.repeat(40),
  });
  assert.notEqual(push.status, 0);
  assert.match(push.stderr, /must be triggered by a push event/);

  // The trusted context is validated before the remote is touched, so each
  // malformed context reports its own reason.
  const pushNoTag = runWith(['release-push'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
    GITHUB_SHA: 'a'.repeat(40),
  });
  assert.notEqual(pushNoTag.status, 0);
  assert.match(pushNoTag.stderr, /A stable release tag argument is required/);

  const pushRef = runWith(['release-push'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
    GITHUB_REF_NAME: 'v1.0.0-beta.1',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_EVENT_NAME: 'push',
    GITHUB_SHA: 'a'.repeat(40),
  });
  assert.notEqual(pushRef.status, 0);
  assert.match(pushRef.stderr, /does not name the tag v1\.0\.0-beta\.1/);

  const noTag = runWith(['release-manifest', '--digest', DIGEST], {});
  assert.notEqual(noTag.status, 0);
  assert.match(noTag.stderr, /--tag flag is required/);

  // The exact release-absence read stays canonical-only and fails before any
  // network read for a foreign repository or a legacy tag.
  const absentNoTag = runWith(['release-absent'], {});
  assert.notEqual(absentNoTag.status, 0);
  assert.match(absentNoTag.stderr, /--tag flag is required/);

  const absentForeign = runWith(['release-absent', '--tag', 'v1.0.0'], {
    GITHUB_REPOSITORY: 'example/other',
  });
  assert.notEqual(absentForeign.status, 0);
  assert.match(absentForeign.stderr, /must be abbottis\/ArkeBraid/);

  const absentLegacy = runWith(['release-absent', '--tag', 'v0.3.0'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
  });
  assert.notEqual(absentLegacy.status, 0);
  assert.match(absentLegacy.stderr, /does not use the verified release path/);

  const badDigest = runWith(
    ['release-manifest', '--tag', 'v1.0.0-beta.1', '--digest', 'sha256:zz'],
    { GITHUB_REPOSITORY: CANONICAL_REPOSITORY },
  );
  assert.notEqual(badDigest.status, 0);
  assert.match(badDigest.stderr, /sha256 digest/);

  // The reviewed notes packet for the exact beta tag is prepared in this
  // candidate, so the gate must accept it.
  const notes = runWith(['release-notes'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
    GITHUB_REF_NAME: 'v1.0.0-beta.1',
  });
  assert.equal(notes.status, 0, notes.stderr);
  assert.match(
    notes.stdout,
    /PASS the reviewed release notes exist at docs\/releases\/v1\.0\.0-beta\.1\.md/,
  );

  const notesUnauthorised = runWith(['release-notes'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
    GITHUB_REF_NAME: 'v2.0.0-beta.1',
  });
  assert.notEqual(notesUnauthorised.status, 0);
  assert.match(notesUnauthorised.stderr, /not authorised/);

  const directory = mkdtempSync(join(tmpdir(), 'release-spdx-'));
  try {
    const file = join(directory, 'attestation.json');
    writeFileSync(file, '[]');
    const empty = runWith(
      ['release-spdx-attestation', '--file', file, '--digest', DIGEST],
      { GITHUB_REPOSITORY: CANONICAL_REPOSITORY },
    );
    assert.notEqual(empty.status, 0);
    assert.match(
      empty.stderr,
      /The SPDX attestation verification result is not a non-empty array/,
    );

    writeFileSync(file, 'not json');
    const malformed = runWith(
      ['release-spdx-attestation', '--file', file, '--digest', DIGEST],
      { GITHUB_REPOSITORY: CANONICAL_REPOSITORY },
    );
    assert.notEqual(malformed.status, 0);
    assert.match(malformed.stderr, /verification result at .* is not JSON/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const workflow = readFileSync(
  new URL('../.github/workflows/release.yml', import.meta.url),
  'utf8',
);

const jobBlock = (name) => {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line === `  ${name}:`);
  assert.notEqual(start, -1, `the release workflow must define a ${name} job`);
  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (/^ {2}\S/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
};

test('routes the modern-only jobs behind the exact route and the verified gate', () => {
  for (const name of ['sign', 'verify', 'release']) {
    assert.match(
      jobBlock(name),
      /if: needs\.publish\.outputs\.modern == 'true'/,
      `${name} must be modern-only`,
    );
  }
  assert.match(jobBlock('verify'), /needs: \[publish, sign\]/);
  assert.match(
    jobBlock('verify'),
    /verified: \$\{\{ steps\.result\.outputs\.verified \}\}/,
  );
  assert.match(jobBlock('release'), /needs: \[publish, verify\]/);
  assert.match(
    jobBlock('release'),
    /needs\.verify\.outputs\.verified == 'true'/,
  );
});

test('routes the exact release tag before anything is built or pushed', () => {
  const publish = jobBlock('publish');
  assert.match(
    publish,
    /- name: Route the release tag\n {8}id: route\n {8}run: node scripts\/check-release-version\.mjs route >>"\$GITHUB_OUTPUT"/,
  );
  assert.match(publish, /modern: \$\{\{ steps\.route\.outputs\.modern \}\}/);
  assert.match(publish, /channel: \$\{\{ steps\.route\.outputs\.channel \}\}/);
  // The prepare gate is entered only on the modern route; every other stable
  // tag keeps the legacy path and never reaches it.
  assert.match(
    publish,
    /- name: Verify the authorised release tag, source and release notes\n {8}if: steps\.route\.outputs\.modern == 'true'/,
  );
  assert.match(publish, /check-release-version\.mjs release-prepare/);
  assert.match(publish, /check-release-version\.mjs release-push/);
  // The legacy `gh release view` duplicate probe is kept for the legacy route
  // only, so a generic `gh` failure is never mistaken for release absence.
  assert.match(publish, /if \[ "\$MODERN" != "true" \]; then/);
  assert.match(publish, /if gh release view "\$GITHUB_REF_NAME"/);
});

test('separates signing, verification and finalisation authority', () => {
  const sign = jobBlock('sign');
  assert.match(sign, /id-token: write/);
  assert.match(sign, /attestations: write/);
  assert.doesNotMatch(sign, /gh release create/);
  assert.doesNotMatch(sign, /cosign verify/);

  const verify = jobBlock('verify');
  for (const forbidden of [
    'id-token: write',
    'attestations: write',
    'packages: write',
    'contents: write',
  ]) {
    assert.ok(!verify.includes(forbidden), `verify must not hold ${forbidden}`);
  }
  assert.doesNotMatch(verify, /gh release create/);
  assert.doesNotMatch(verify, /cosign sign/);
  assert.doesNotMatch(verify, /actions\/attest@/);

  const release = jobBlock('release');
  const permissions = release.slice(release.indexOf('permissions:'));
  assert.match(permissions, /contents: write/);
  for (const forbidden of [
    'id-token: write',
    'packages: write',
    'attestations: write',
  ]) {
    assert.ok(
      !permissions.includes(forbidden),
      `release must not hold ${forbidden}`,
    );
  }

  const publish = jobBlock('publish');
  assert.match(publish, /outputs:/);
  assert.match(publish, /digest: \$\{\{ steps\.publish\.outputs\.digest \}\}/);
  assert.doesNotMatch(publish, /cosign sign/);
  assert.doesNotMatch(publish, /actions\/attest@/);
});

test('marks only the beta channel as a prerelease and never as Latest', () => {
  const release = jobBlock('release');
  const create = release.slice(release.indexOf('flags=('));
  assert.match(create, /--verify-tag/);
  assert.match(create, /--generate-notes/);
  assert.match(create, /--notes-file "\$RUNNER_TEMP\/notes\.md"/);
  // The beta channel keeps the prerelease flag and never becomes Latest; the
  // exact stable channel is explicitly Latest, and any other channel fails
  // closed instead of publishing with the wrong flags.
  assert.match(create, /case "\$CHANNEL" in/);
  assert.match(create, /flags\+=\(--prerelease --latest=false\)/);
  assert.match(create, /flags\+=\(--latest=true\)/);
  assert.match(
    create,
    /\*\)\n\s+printf 'The release channel %s is not authorised; refusing to finalise\.\\n'/,
  );
  assert.match(
    create,
    /gh release create "\$GITHUB_REF_NAME" "\$\{flags\[@\]\}"/,
  );
  assert.match(
    jobBlock('release'),
    /release-finalisation \\\n\s+--channel "\$CHANNEL"/,
  );

  // The legacy stable path keeps the existing command and never gains a flag.
  const publish = jobBlock('publish');
  const stable = publish.slice(publish.lastIndexOf('gh release create'));
  assert.match(
    stable,
    /gh release create "\$GITHUB_REF_NAME" --verify-tag --generate-notes \\\n/,
  );
  assert.ok(!stable.includes('--prerelease'));
  assert.ok(!stable.includes('--latest'));
});

test('keeps the legacy stable notes and build while the modern path uses the qualification build', () => {
  const publish = jobBlock('publish');

  // The stable GitHub release notes keep the repository-qualified immutable
  // inspect reference, not the bare sha256 digest used by the beta guards.
  const stable = publish.slice(publish.lastIndexOf('gh release create'));
  assert.match(
    stable,
    /Container image: \\`\$image\\` \(immutable reference: \\`\$reference\\`\)\./,
  );
  assert.ok(!stable.includes('${reference##*@}'));
  assert.match(
    publish,
    /reference=\$\(docker image inspect --format '\{\{index \.RepoDigests 0\}\}' "\$image"\)/,
  );

  // The stable image is still built with the existing plain docker build.
  assert.match(publish, /docker build \\\n/);
  assert.ok(!stable.includes('docker buildx'));

  // The modern image is built exactly like the qualification candidate and
  // smoke-tested as the loaded image before it is pushed.
  const modernBuild = publish.slice(
    publish.indexOf('if [ "$MODERN" = "true" ]; then'),
    publish.indexOf('ARKEBRAID_IMAGE='),
  );
  assert.match(modernBuild, /docker buildx build \\\n/);
  assert.match(modernBuild, /--platform "linux\/amd64"/);
  assert.match(modernBuild, /--provenance=false/);
  assert.match(modernBuild, /--sbom=false/);
  assert.match(modernBuild, /--load/);
  assert.match(
    publish,
    /ARKEBRAID_IMAGE="\$image" node scripts\/smoke-compose\.mjs/,
  );

  // The modern digest is re-resolved from the published tag, required to be
  // the single-platform manifest, and read back for platform and labels.
  assert.match(
    publish,
    /check-release-version\.mjs release-manifest \\\n\s+--tag "\$GITHUB_REF_NAME" --digest "\$digest"/,
  );
});

test('re-checks the release boundary immediately before the push and the release', () => {
  const publish = jobBlock('publish');
  const guard = publish.indexOf('check-release-version.mjs release-push');
  const push = publish.indexOf('docker push');
  assert.ok(
    guard !== -1 && guard < push,
    'the push guard must precede the push',
  );

  const release = jobBlock('release');
  const digest = release.indexOf('check-release-version.mjs release-digest');
  const create = release.indexOf('gh release create');
  assert.ok(
    digest !== -1 && digest < create,
    'the digest re-check must precede the release creation',
  );

  // Verification and finalisation are separated from signing authority.
  assert.doesNotMatch(publish, /release-finalisation/);
  assert.match(release, /check-release-version\.mjs release-digest/);
  assert.match(release, /check-release-version\.mjs release-absent/);
  assert.match(release, /check-release-version\.mjs release-finalisation/);
  assert.match(release, /--verified "\$VERIFIED"/);
});

test('verifies both hydrated DSSE bodies and the real image inventory', () => {
  const verify = jobBlock('verify');
  assert.match(verify, /--predicate-type https:\/\/slsa\.dev\/provenance\/v1/);
  // actions/attest@v4.2.2 emits the exact versioned SPDX predicate URI, and
  // `gh attestation verify --predicate-type` compares it exactly.
  assert.match(verify, /--predicate-type https:\/\/spdx\.dev\/Document\/v2\.3/);
  assert.ok(!verify.includes('--predicate-type https://spdx.dev/Document '));
  assert.match(verify, /check-release-version\.mjs release-provenance/);
  assert.match(verify, /check-release-version\.mjs release-spdx-attestation/);
  assert.match(verify, /check-release-version\.mjs release-manifest/);
  assert.match(verify, /check-release-version\.mjs release-signature/);

  // The negative controls must fail for the policy reason, not for transport.
  assert.match(verify, /no matching CertificateIdentity found/);
  assert.match(
    verify,
    /provided artifact digest does not match any digest in statement/,
  );
  assert.match(
    verify,
    /timeout\|no such host\|connection refused\|i\/o timeout/,
  );

  // Signing authority holds the OIDC and attestation writes; verification and
  // finalisation hold neither.
  assert.match(
    jobBlock('sign'),
    /actions\/attest@1e69f48acb82d1966a394da916b4c1698aa569d6 # v4\.2\.2/,
  );
  assert.match(jobBlock('sign'), /push-to-registry: false/);
});

test('changes only the expected SAN in the identity negative', () => {
  const negative = jobBlock('verify').slice(
    jobBlock('verify').indexOf('- name: Reject a wrong identity'),
  );
  const identityBlock = negative.slice(
    0,
    negative.indexOf('cosign verify-blob-attestation'),
  );
  const claimBlock = negative.slice(
    negative.indexOf('cosign verify-blob-attestation'),
  );

  // The expected identity is the only field that differs from the real one, and
  // it names the ci.yml workflow at this same real tag ref.
  assert.ok(
    identityBlock.includes(
      'wrong_identity="https://github.com/$GITHUB_REPOSITORY/.github/workflows/ci.yml@$GITHUB_REF"',
    ),
  );
  assert.ok(identityBlock.includes('--certificate-identity "$wrong_identity"'));

  // Every other identity field keeps the real tag, commit and issuer, so cosign
  // checks the certificate extensions first and fails only at the SAN.
  assert.ok(
    identityBlock.includes('--certificate-github-workflow-ref "$GITHUB_REF"'),
  );
  assert.ok(
    identityBlock.includes('--certificate-github-workflow-sha "$GITHUB_SHA"'),
  );
  assert.ok(identityBlock.includes('--certificate-oidc-issuer "$OIDC_ISSUER"'));
  assert.ok(
    identityBlock.includes(
      '--certificate-github-workflow-repository "$GITHUB_REPOSITORY"',
    ),
  );
  assert.ok(
    identityBlock.includes('--certificate-github-workflow-trigger "push"'),
  );
  assert.ok(!identityBlock.includes('refs/heads/main'));

  // The only accepted rejection reason is the SAN mismatch, and a transport
  // failure is never accepted.
  assert.ok(
    identityBlock.includes('grep -Fq "no matching CertificateIdentity found"'),
  );
  assert.ok(
    identityBlock.includes('The identity check failed for a transport reason'),
  );

  // The claim positive and the wrong-digest negative keep the release identity.
  assert.ok(claimBlock.includes('--certificate-identity "$identity"'));
  assert.ok(
    claimBlock.includes(
      'provided artifact digest does not match any digest in statement',
    ),
  );
});

test('composes the release notes from the reviewed packet in this checkout', () => {
  const release = jobBlock('release');
  assert.match(release, /check-release-version\.mjs release-notes/);
  assert.match(release, /cat "docs\/releases\/\$\{GITHUB_REF_NAME\}\.md"/);
  assert.match(release, /--notes-file "\$RUNNER_TEMP\/notes\.md"/);
  assert.match(release, /Immutable digest: `%s`/);
  assert.match(
    release,
    /candidate qualification workflow is a different artifact/,
  );
});

test('pushes only the versioned release tag and never a mutable alias', () => {
  assert.ok(!workflow.includes('--bundle-from-oci'));
  const publish = jobBlock('publish');
  assert.equal((publish.match(/docker push/g) ?? []).length, 1);
  assert.match(
    publish,
    /image="ghcr\.io\/\$\{GITHUB_REPOSITORY,,\}:\$GITHUB_REF_NAME"/,
  );
  assert.ok(!publish.includes(':latest'));
});

test('keeps the workflow-wide permissions unchanged', () => {
  assert.match(
    workflow,
    /^permissions:\n {2}checks: read\n {2}contents: write\n {2}packages: write\n/m,
  );
});
