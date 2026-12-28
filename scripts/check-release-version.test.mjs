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
  assertAuthorisedBetaTag,
  assertBetaFinalisation,
  assertBetaImageAbsent,
  assertProtectedMainCheck,
  assertProtectedMainRun,
  assertReleaseProvenanceStatement,
  assertReleaseSignatureBundle,
  assertReleaseSpdxDocument,
  assertReleaseTag,
  assertReleaseVersion,
  assertResolvedDigest,
  assertTagPeelsToCommit,
  classifyReleaseTag,
  classifyReleaseVersion,
  digestHex,
  requireDigest,
  CANONICAL_IMAGE,
  CANONICAL_REPOSITORY,
  OIDC_ISSUER,
  PROVENANCE_PREDICATE,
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

// --- Offline matrix: beta routing, digest binding and sequencing ----------

const DIGEST = `sha256:${'c'.repeat(64)}`;
const OTHER_DIGEST = `sha256:${'d'.repeat(64)}`;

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
        { referenceType: 'purl', referenceLocator: 'pkg:npm/example@1.0.0' },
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

const provenanceResult = (statementOverrides = {}) => {
  const statement = {
    predicateType: PROVENANCE_PREDICATE,
    subject: [{ name: CANONICAL_IMAGE, digest: { sha256: 'c'.repeat(64) } }],
    ...statementOverrides,
  };
  return [
    {
      attestation: {
        bundle: {
          dsseEnvelope: {
            payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
          },
        },
      },
    },
  ];
};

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
    assertBetaImageAbsent({ tag: 'v1.0.0-beta.1', status: 404 }),
  );
  assert.throws(
    () =>
      assertBetaImageAbsent({
        tag: 'v1.0.0-beta.1',
        status: 200,
        digest: OTHER_DIGEST,
      }),
    /already exists at sha256:ddd/,
  );
  for (const status of [401, 403, 500, 503]) {
    assert.throws(
      () => assertBetaImageAbsent({ tag: 'v1.0.0-beta.1', status }),
      /failing closed instead of treating it as absent/,
      String(status),
    );
  }
});

test('requires verification before the beta prerelease is finalised', () => {
  assert.doesNotThrow(() =>
    assertBetaFinalisation({
      repository: CANONICAL_REPOSITORY,
      tag: 'v1.0.0-beta.1',
      digest: DIGEST,
      verified: true,
    }),
  );
  for (const verified of [false, undefined, 'true']) {
    assert.throws(
      () =>
        assertBetaFinalisation({
          repository: CANONICAL_REPOSITORY,
          tag: 'v1.0.0-beta.1',
          digest: DIGEST,
          verified,
        }),
      /must be verified before the prerelease/,
      String(verified),
    );
  }
  assert.throws(
    () =>
      assertBetaFinalisation({
        repository: CANONICAL_REPOSITORY,
        tag: 'v2.0.0-beta.1',
        digest: DIGEST,
        verified: true,
      }),
    /not authorised/,
  );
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

  assert.doesNotThrow(() =>
    assertReleaseProvenanceStatement(provenanceResult(), DIGEST),
  );
  assert.throws(
    () =>
      assertReleaseProvenanceStatement(
        provenanceResult({ predicateType: 'https://spdx.dev/Document' }),
        DIGEST,
      ),
    /unexpected predicate/,
  );
  assert.throws(
    () =>
      assertReleaseProvenanceStatement(
        provenanceResult({
          subject: [
            { name: CANONICAL_IMAGE, digest: { sha256: 'd'.repeat(64) } },
          ],
        }),
        DIGEST,
      ),
    /subject does not bind the published digest/,
  );
  assert.throws(
    () =>
      assertReleaseProvenanceStatement(
        provenanceResult({ subject: [] }),
        DIGEST,
      ),
    /exactly one subject/,
  );
  assert.throws(
    () => assertReleaseProvenanceStatement([{ attestation: {} }], DIGEST),
    /no hydrated bundle/,
  );
});

test('validates digest shape and hex extraction', () => {
  assert.equal(digestHex(DIGEST), 'c'.repeat(64));
  assert.doesNotThrow(() => requireDigest(DIGEST, 'digest'));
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

test('the CLI fails closed for unauthorised, unverified or malformed beta modes', () => {
  const runWith = (args, env) =>
    spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });

  const unauthorised = runWith(['beta-authority'], {
    GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
    GITHUB_REF_NAME: 'v2.0.0-beta.1',
    GITHUB_SHA: 'a'.repeat(40),
  });
  assert.notEqual(unauthorised.status, 0);
  assert.match(unauthorised.stderr, /not authorised/);

  const foreign = runWith(['beta-authority'], {
    GITHUB_REPOSITORY: 'example/other',
    GITHUB_REF_NAME: 'v1.0.0-beta.1',
    GITHUB_SHA: 'a'.repeat(40),
  });
  assert.notEqual(foreign.status, 0);
  assert.match(foreign.stderr, /must be abbottis\/ArkeBraid/);

  const unverified = runWith(
    ['beta-finalisation', '--digest', DIGEST, '--verified', 'false'],
    {
      GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
      GITHUB_REF_NAME: 'v1.0.0-beta.1',
    },
  );
  assert.notEqual(unverified.status, 0);
  assert.match(unverified.stderr, /must be verified before the prerelease/);

  const missingFlag = runWith(['beta-image'], {});
  assert.notEqual(missingFlag.status, 0);
  assert.match(missingFlag.stderr, /--tag flag is required/);

  const malformed = runWith(
    ['beta-finalisation', '--digest', 'sha256:zz', '--verified', 'true'],
    {
      GITHUB_REPOSITORY: CANONICAL_REPOSITORY,
      GITHUB_REF_NAME: 'v1.0.0-beta.1',
    },
  );
  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /sha256 digest/);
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

test('routes the beta-only jobs behind the prerelease tag and the verified gate', () => {
  for (const name of ['sign', 'verify', 'release']) {
    assert.match(
      jobBlock(name),
      /if: contains\(github\.ref_name, '-'\)/,
      `${name} must be beta-only`,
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

test('marks only the beta prerelease and never as Latest', () => {
  const release = jobBlock('release');
  const create = release.slice(release.indexOf('gh release create'));
  assert.match(create, /--verify-tag/);
  assert.match(create, /--prerelease/);
  assert.match(create, /--latest=false/);

  const stable = jobBlock('publish').split('else')[1] ?? '';
  assert.match(
    stable,
    /gh release create "\$GITHUB_REF_NAME" --verify-tag --generate-notes/,
  );
  assert.ok(!stable.includes('--prerelease'));
  assert.ok(!stable.includes('--latest'));
});

test('pushes only the versioned beta tag and never a mutable alias', () => {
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
