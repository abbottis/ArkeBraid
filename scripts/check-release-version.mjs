import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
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

// --- Protected main binding (beta prereleases only) -----------------------
//
// A beta prerelease must be traceable to the exact successful protected `main`
// push of `ci.yml`. The ancestry check and the loose "baseline succeeded"
// query are not enough: neither binds the baseline conclusion to the run that
// actually built that commit on `main`. The guards below mirror the binding
// already used by the candidate qualification workflow without importing or
// modifying it (that file belongs to a separate workstream).

export const CI_WORKFLOW_PATH = '.github/workflows/ci.yml';
export const REQUIRED_CHECK = 'baseline';
const SHA_PATTERN = /^[0-9a-f]{40}$/;

/**
 * Require a 40-character lowercase hexadecimal Git object name.
 *
 * @param {unknown} value
 * @param {string} label
 */
export function requireHexSha(value, label) {
  if (typeof value !== 'string' || !SHA_PATTERN.test(value)) {
    throw new Error(
      `${label} must be a 40-character lowercase hexadecimal SHA.`,
    );
  }
}

/**
 * Require exactly one completed successful `ci.yml` push run on `main` for the
 * exact commit and return its check-suite id.
 *
 * @param {{ runs: unknown, sha: string }} input
 * @returns {number}
 */
export function assertProtectedMainRun({ runs, sha }) {
  requireHexSha(sha, 'commit');
  if (!Array.isArray(runs)) {
    throw new Error('The workflow-run listing is not an array.');
  }
  const matches = runs.filter(
    (run) =>
      run?.path === CI_WORKFLOW_PATH &&
      run?.event === 'push' &&
      run?.head_branch === 'main' &&
      run?.head_sha === sha,
  );
  if (matches.length !== 1) {
    throw new Error(
      `Exactly one protected main push run is required, found ${matches.length}.`,
    );
  }
  const [run] = matches;
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    throw new Error('The protected main push run did not succeed.');
  }
  if (!Number.isInteger(run.check_suite_id) || run.check_suite_id <= 0) {
    throw new Error('The protected main push run has no usable check suite.');
  }
  return run.check_suite_id;
}

/**
 * Require exactly one successful `baseline` check run by GitHub Actions that
 * belongs to the protected run's check suite.
 *
 * @param {{ runs: unknown, suiteId: number, sha: string }} input
 */
export function assertProtectedMainCheck({ runs, suiteId, sha }) {
  requireHexSha(sha, 'check commit');
  if (!Array.isArray(runs)) {
    throw new Error('The check-run listing is not an array.');
  }
  const baseline = runs.filter(
    (run) =>
      run?.name === REQUIRED_CHECK && run?.app?.slug === 'github-actions',
  );
  if (baseline.length !== 1) {
    throw new Error(
      `Exactly one ${REQUIRED_CHECK} check run is required, found ${baseline.length}.`,
    );
  }
  const [run] = baseline;
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    throw new Error(`The ${REQUIRED_CHECK} check did not succeed.`);
  }
  if (run.check_suite?.id !== suiteId) {
    throw new Error(
      `The ${REQUIRED_CHECK} check does not belong to the protected main push run.`,
    );
  }
}

/**
 * Require the live remote tag to peel to the checked-out commit.
 *
 * @param {{ tag: string, expectedSha: string, peeledSha: string }} input
 */
export function assertTagPeelsToCommit({ tag, expectedSha, peeledSha }) {
  requireHexSha(expectedSha, 'checked-out commit');
  requireHexSha(peeledSha, `the live tag ${String(tag)}`);
  if (peeledSha !== expectedSha) {
    throw new Error(
      `The live tag ${String(tag)} does not peel to the checked-out commit ${expectedSha}.`,
    );
  }
}

function git(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(
      `git ${args.join(' ')} failed: ${(result.stderr ?? '').trim()}`,
    );
  }
  return result.stdout;
}

function ghJson(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  if (result.status !== 0 || typeof result.stdout !== 'string')
    return undefined;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
}

async function readJson(url) {
  const response = await fetch(url, {
    redirect: 'error',
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': 'arkebraid-release-preflight',
    },
  });
  if (!response.ok) {
    throw new Error(
      `GET ${url} returned HTTP ${response.status}; failing closed.`,
    );
  }
  return response.json();
}

async function listWorkflowRuns(repository, sha) {
  const path = `repos/${repository}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=50`;
  const viaToken = ghJson(['api', '--method', 'GET', path]);
  if (Array.isArray(viaToken?.workflow_runs)) return viaToken.workflow_runs;
  // The scoped token may lack `actions: read`; the repository is public, so
  // fall back to the same unauthenticated read. Anything else fails closed.
  const anonymous = await readJson(`https://api.github.com/${path}`);
  if (!Array.isArray(anonymous?.workflow_runs)) {
    throw new Error(
      'The workflow-run listing is not an array; failing closed.',
    );
  }
  return anonymous.workflow_runs;
}

async function listCheckRuns(repository, commit) {
  const path = `repos/${repository}/commits/${commit}/check-runs?per_page=100`;
  const viaToken = ghJson(['api', '--method', 'GET', path]);
  if (Array.isArray(viaToken?.check_runs)) return viaToken.check_runs;
  const anonymous = await readJson(`https://api.github.com/${path}`);
  if (!Array.isArray(anonymous?.check_runs)) {
    throw new Error('The check-run listing is not an array; failing closed.');
  }
  return anonymous.check_runs;
}

function tagCommitGuard(tag) {
  if (typeof tag !== 'string' || tag.length === 0) {
    throw new Error('A release tag argument is required.');
  }
  const head = git(['rev-parse', 'HEAD']).trim();
  const peeled = git(['ls-remote', 'origin', `refs/tags/${tag}^{}`]).trim();
  const plain =
    peeled || git(['ls-remote', 'origin', `refs/tags/${tag}`]).trim();
  const sha = plain.split(/\s+/)[0];
  assertTagPeelsToCommit({ tag, expectedSha: head, peeledSha: sha });
  console.log(`PASS the live tag ${tag} peels to ${head}`);
}

async function betaCiGuard() {
  const repository = process.env.GITHUB_REPOSITORY;
  const sha = process.env.GITHUB_SHA;
  requireHexSha(sha, 'GITHUB_SHA');
  if (
    typeof repository !== 'string' ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)
  ) {
    throw new Error('GITHUB_REPOSITORY is not a repository slug.');
  }
  const suiteId = assertProtectedMainRun({
    runs: await listWorkflowRuns(repository, sha),
    sha,
  });
  assertProtectedMainCheck({
    runs: await listCheckRuns(repository, sha),
    suiteId,
    sha,
  });
  console.log(
    `PASS the protected main push run and the ${REQUIRED_CHECK} check succeeded for ${sha}`,
  );
}

// --- Beta publication authority and immutable digest binding --------------
//
// `assertReleaseVersion`/`assertReleaseTag` deliberately accept every
// well-formed X.Y.Z-beta.N tag, so the validator stays general. Publication is
// narrower and fails closed: only the exact authorised beta tag is published,
// only from this repository, only after the live tag peels to the tested
// protected commit and the protected main run succeeded, and only when the
// registry resolves that tag to exactly the digest that is signed and
// attested. The pure guards are exported so the offline matrix can prove the
// routing without a registry, a signature or a release.

export const CANONICAL_REPOSITORY = 'abbottis/ArkeBraid';
export const CANONICAL_IMAGE = 'ghcr.io/abbottis/arkebraid';
export const RELEASE_WORKFLOW_PATH = '.github/workflows/release.yml';
export const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const PROVENANCE_PREDICATE = 'https://slsa.dev/provenance/v1';
// The only beta tag the release workflow may publish. A future reviewed policy
// change is required before any other beta tag can be published.
export const AUTHORISED_BETA_TAGS = Object.freeze(['v1.0.0-beta.1']);

const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * Require a sha256 content digest.
 *
 * @param {unknown} value
 * @param {string} label
 */
export function requireDigest(value, label) {
  if (typeof value !== 'string' || !DIGEST_PATTERN.test(value)) {
    throw new Error(
      `${label} must be a sha256 digest (sha256: followed by 64 lowercase hexadecimal characters).`,
    );
  }
}

/**
 * Return the hexadecimal part of a sha256 digest.
 *
 * @param {unknown} digest
 * @returns {string}
 */
export function digestHex(digest) {
  requireDigest(digest, 'digest');
  return digest.slice('sha256:'.length);
}

/**
 * Classify a release tag as 'stable', 'beta' or undefined.
 *
 * @param {unknown} tag
 * @returns {'stable' | 'beta' | undefined}
 */
export function classifyReleaseTag(tag) {
  if (typeof tag !== 'string' || !RELEASE_TAG.test(tag)) return undefined;
  return tag.includes('-') ? 'beta' : 'stable';
}

/**
 * Require the exact authorised beta tag from the canonical repository. Any
 * other well-formed beta tag is rejected here even though the validator above
 * accepts it, so publication stays closed until a reviewed policy changes it.
 *
 * @param {{ repository: unknown, tag: unknown }} input
 */
export function assertAuthorisedBetaTag({ repository, tag }) {
  if (repository !== CANONICAL_REPOSITORY) {
    throw new Error(
      `The beta release repository must be ${CANONICAL_REPOSITORY}, not ${String(repository)}.`,
    );
  }
  if (typeof tag !== 'string' || tag.length === 0) {
    throw new Error('A beta release tag argument is required.');
  }
  const version = tag.startsWith('v') ? tag.slice(1) : tag;
  if (classifyReleaseVersion(version) !== 'beta') {
    throw new Error(
      `The beta release tag ${tag} must be an X.Y.Z-beta.N prerelease tag.`,
    );
  }
  if (!AUTHORISED_BETA_TAGS.includes(tag)) {
    throw new Error(
      `The beta tag ${tag} is not authorised for publication; only ${AUTHORISED_BETA_TAGS.join(', ')} may be published until a reviewed policy changes this.`,
    );
  }
}

/**
 * Require the registry to resolve a tag to exactly one digest, equal to the
 * digest that was signed and attested.
 *
 * @param {{ tag: unknown, expected: unknown, resolved: unknown }} input
 */
export function assertResolvedDigest({ tag, expected, resolved }) {
  requireDigest(expected, 'the published digest');
  if (!Array.isArray(resolved) || resolved.length !== 1) {
    throw new Error(
      `Exactly one registry digest is required for ${String(tag)}, found ${Array.isArray(resolved) ? resolved.length : 'none'}.`,
    );
  }
  requireDigest(resolved[0], 'the resolved registry digest');
  if (resolved[0] !== expected) {
    throw new Error(
      `The registry digest for ${String(tag)} differs from the published digest.`,
    );
  }
}

/**
 * Require that no published image exists at the authorised beta tag. A missing
 * tag (404) is the only answer that permits publication; an existing image is
 * never overwritten and any other answer fails closed.
 *
 * @param {{ tag: unknown, status: unknown, digest: unknown }} input
 */
export function assertBetaImageAbsent({ tag, status, digest }) {
  if (status === 404) return;
  if (status === 200) {
    throw new Error(
      `The beta image tag ${String(tag)} already exists${typeof digest === 'string' ? ` at ${digest}` : ''}; refusing to overwrite a published beta image.`,
    );
  }
  throw new Error(
    `The registry answered HTTP ${String(status)} for ${String(tag)}; failing closed instead of treating it as absent.`,
  );
}

/**
 * Model the finalisation gate: the authorised beta tag and digest are required
 * and the image signature and attestations must already be verified. The
 * workflow enforces the same ordering with `needs: [publish, verify]`; this
 * guard makes the sequencing explicit and testable offline.
 *
 * @param {{ repository: unknown, tag: unknown, digest: unknown, verified: unknown }} input
 */
export function assertBetaFinalisation({ repository, tag, digest, verified }) {
  assertAuthorisedBetaTag({ repository, tag });
  requireDigest(digest, 'the published digest');
  if (verified !== true) {
    throw new Error(
      'The beta image signature and attestations must be verified before the prerelease is created.',
    );
  }
}

/**
 * Require the image-derived SPDX document to describe exactly the published
 * digest as a real container inventory.
 *
 * @param {unknown} document
 * @param {unknown} digest
 */
export function assertReleaseSpdxDocument(document, digest) {
  const hex = digestHex(digest);
  if (document?.spdxVersion !== 'SPDX-2.3') {
    throw new Error('The generated SPDX document is not SPDX-2.3.');
  }
  const relationships = document?.relationships;
  if (!Array.isArray(relationships)) {
    throw new Error('The SPDX document has no relationship list.');
  }
  const describes = relationships.filter(
    (entry) => entry?.relationshipType === 'DESCRIBES',
  );
  if (describes.length !== 1) {
    throw new Error(
      `The SPDX document has ${describes.length} DESCRIBES relationships, not one.`,
    );
  }
  const packages = document?.packages;
  if (!Array.isArray(packages)) {
    throw new Error('The SPDX document has no package list.');
  }
  const root = packages.find(
    (entry) => entry?.SPDXID === describes[0].relatedSpdxElement,
  );
  if (!root) {
    throw new Error('The SPDX subject package is missing.');
  }
  if (root.primaryPackagePurpose !== 'CONTAINER') {
    throw new Error('The SPDX subject is not a container package.');
  }
  const checksum = (root.checksums ?? []).find(
    (entry) => entry?.algorithm === 'SHA256',
  );
  if (checksum?.checksumValue !== hex) {
    throw new Error(
      'The SPDX subject checksum does not equal the published digest.',
    );
  }
  const purlTypes = new Map();
  for (const entry of packages) {
    for (const reference of entry?.externalRefs ?? []) {
      if (reference?.referenceType !== 'purl') continue;
      const locator = reference.referenceLocator;
      if (typeof locator !== 'string' || !locator.startsWith('pkg:')) continue;
      const type = locator.slice('pkg:'.length).split('/')[0];
      purlTypes.set(type, (purlTypes.get(type) ?? 0) + 1);
    }
  }
  if ((purlTypes.get('oci') ?? 0) < 1) {
    throw new Error('The SPDX document has no container purl.');
  }
  if ((purlTypes.get('npm') ?? 0) < 1 || (purlTypes.get('deb') ?? 0) < 1) {
    throw new Error(
      'The SPDX document is not a real image inventory of application and operating-system packages.',
    );
  }
  return {
    packages: packages.length,
    application: purlTypes.get('npm'),
    operatingSystem: purlTypes.get('deb'),
  };
}

// Cosign v3.1.7 prints a JSON array of signature payloads. For an OCI bundle the
// verifier rewrites each payload into `critical.image["docker-manifest-digest"]`
// plus a named `critical.identity["docker-reference"]`, and the transformed
// critical type becomes https://sigstore.dev/cosign/sign/v1. That rewrite is a
// static attestation and need not re-emit Optional.Subject or Optional.Issuer,
// so the certificate is authenticated by the exact required CLI flags instead of
// by duplicated optional fields. The digest and reference are read structurally.
const SIGNATURE_TYPES = new Set([
  'cosign container image signature',
  'https://sigstore.dev/cosign/sign/v1',
]);

/**
 * Require the verified keyless signature to bind the published digest and the
 * published image in the same payload entry.
 *
 * @param {unknown} payload
 * @param {unknown} digest
 * @param {unknown} image
 */
export function assertReleaseSignatureBundle(payload, digest, image) {
  requireDigest(digest, 'published digest');
  if (typeof image !== 'string' || image.length === 0) {
    throw new Error('A published image reference is required.');
  }
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new Error('The signature payload is not a non-empty array.');
  }
  let bound = 0;
  for (const entry of payload) {
    const critical = entry?.critical;
    if (!SIGNATURE_TYPES.has(critical?.type)) {
      throw new Error(
        `The verified signature has an unexpected critical type: ${String(critical?.type)}.`,
      );
    }
    const identity = critical?.identity ?? {};
    const digests = new Set();
    const images = [];
    const reference = identity['docker-reference'];
    if (typeof reference === 'string') images.push(reference.split('@')[0]);
    for (const container of [critical?.image, identity]) {
      if (!container || typeof container !== 'object') continue;
      for (const [key, value] of Object.entries(container)) {
        if (typeof value === 'string' && key === 'docker-manifest-digest') {
          digests.add(value);
        }
      }
    }
    const issuer = entry?.optional?.Issuer;
    if (issuer !== undefined && issuer !== OIDC_ISSUER) {
      throw new Error('The verified signature has a different OIDC issuer.');
    }
    if (digests.has(digest) && images.includes(image)) bound += 1;
  }
  if (bound === 0) {
    throw new Error(
      'The verified signature does not bind the published digest and image in the same payload entry.',
    );
  }
  return { entries: payload.length, bound };
}

/**
 * Require the verified SLSA provenance attestation to carry a hydrated bundle
 * whose single subject binds the published digest.
 *
 * @param {unknown} result
 * @param {unknown} digest
 */
export function assertReleaseProvenanceStatement(result, digest) {
  requireDigest(digest, 'published digest');
  const entries = Array.isArray(result)
    ? result
    : Array.isArray(result?.verificationResults)
      ? result.verificationResults
      : null;
  if (!entries || entries.length === 0) {
    throw new Error(
      'The provenance verification result is not a non-empty array.',
    );
  }
  const entry = entries[0] ?? {};
  const bundle = entry.attestation?.bundle ?? entry.bundle;
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    throw new Error('The verified provenance carries no hydrated bundle.');
  }
  const payload = bundle.dsseEnvelope?.payload;
  if (typeof payload !== 'string' || payload.length === 0) {
    throw new Error('The verified provenance bundle has no DSSE payload.');
  }
  let statement;
  try {
    statement = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
  } catch {
    throw new Error('The verified provenance payload is not a JSON statement.');
  }
  if (statement?.predicateType !== PROVENANCE_PREDICATE) {
    throw new Error(
      `The verified attestation has an unexpected predicate: ${String(statement?.predicateType)}.`,
    );
  }
  const subjects = Array.isArray(statement.subject) ? statement.subject : [];
  if (subjects.length !== 1) {
    throw new Error(
      'The verified provenance does not have exactly one subject.',
    );
  }
  if (subjects[0]?.digest?.sha256 !== digestHex(digest)) {
    throw new Error(
      'The verified provenance subject does not bind the published digest.',
    );
  }
  return {
    predicate: statement.predicateType,
    subject: typeof subjects[0].name === 'string' ? subjects[0].name : null,
    bundle,
  };
}

// Every media type the registry may serve the tag as. A single-platform release
// image is an image manifest, but accepting the index types keeps the transport
// proof meaningful if the registry ever answers with an index.
const MANIFEST_ACCEPT = [
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
].join(', ');

// Resolve a tag through the registry's own manifest endpoint. The served bytes
// are hashed, so the digest is proven against what the registry actually serves
// rather than against a locally recorded reference. The token value is never
// printed. A non-200 answer is returned as-is so the caller can fail closed.
async function registryManifest(repository, reference) {
  const tokenUrl = `https://ghcr.io/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${repository}:pull`)}`;
  let tokenResponse;
  try {
    tokenResponse = await fetch(tokenUrl, { redirect: 'error' });
  } catch {
    throw new Error(
      'The anonymous token service could not be reached; failing closed.',
    );
  }
  const tokenBody = await tokenResponse.text().catch(() => '');
  if (tokenResponse.status !== 200) {
    throw new Error(
      `The anonymous token service answered HTTP ${tokenResponse.status}; failing closed.`,
    );
  }
  let token;
  try {
    token = JSON.parse(tokenBody).token;
  } catch {
    throw new Error(
      'The anonymous token service returned a malformed token; failing closed.',
    );
  }
  if (typeof token !== 'string' || token.length === 0) {
    throw new Error(
      'The anonymous token service returned no usable token; failing closed.',
    );
  }
  let response;
  try {
    response = await fetch(
      `https://ghcr.io/v2/${repository}/manifests/${reference}`,
      {
        headers: { Accept: MANIFEST_ACCEPT, Authorization: `Bearer ${token}` },
        redirect: 'error',
      },
    );
  } catch {
    throw new Error(
      'The registry manifest could not be reached; failing closed.',
    );
  }
  if (response.status !== 200) {
    return { status: response.status, digest: undefined };
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  const header = response.headers.get('docker-content-digest');
  const digest = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (header !== null && header !== digest) {
    throw new Error(
      'The registry manifest digest header does not match the served bytes; failing closed.',
    );
  }
  return { status: 200, digest };
}

function imageRepository() {
  const repository = process.env.GITHUB_REPOSITORY;
  if (
    typeof repository !== 'string' ||
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)
  ) {
    throw new Error('GITHUB_REPOSITORY is not a repository slug.');
  }
  return repository.toLowerCase();
}

async function betaAuthorityGuard() {
  const tag = process.env.GITHUB_REF_NAME;
  assertAuthorisedBetaTag({
    repository: process.env.GITHUB_REPOSITORY,
    tag,
  });
  tagCommitGuard(tag);
  await betaCiGuard();
  console.log(
    `PASS the authorised beta tag ${tag} is bound to the tested protected commit`,
  );
}

async function betaImageGuard(tag) {
  assertAuthorisedBetaTag({
    repository: process.env.GITHUB_REPOSITORY,
    tag,
  });
  const result = await registryManifest(imageRepository(), tag);
  assertBetaImageAbsent({ tag, status: result.status, digest: result.digest });
  console.log(`PASS no published beta image exists at ${tag}`);
}

async function betaDigestGuard(tag, digest) {
  assertAuthorisedBetaTag({
    repository: process.env.GITHUB_REPOSITORY,
    tag,
  });
  requireDigest(digest, 'the published digest');
  const result = await registryManifest(imageRepository(), tag);
  if (result.status !== 200 || result.digest === undefined) {
    throw new Error(
      `The registry did not serve a manifest for ${tag} (HTTP ${String(result.status)}); failing closed.`,
    );
  }
  assertResolvedDigest({ tag, expected: digest, resolved: [result.digest] });
  console.log(
    `PASS the registry resolves the authorised beta tag ${tag} to exactly ${digest}`,
  );
}

function betaSpdxGuard(file, digest) {
  const summary = assertReleaseSpdxDocument(
    JSON.parse(readFileSync(file, 'utf8')),
    digest,
  );
  console.log(
    `PASS image-derived SPDX binds ${digest} with ${summary.packages} packages (${summary.application} application, ${summary.operatingSystem} operating-system)`,
  );
}

function betaSignatureGuard(file, digest, image) {
  const summary = assertReleaseSignatureBundle(
    JSON.parse(readFileSync(file, 'utf8')),
    digest,
    image,
  );
  console.log(
    `PASS the keyless signature binds ${digest} across ${summary.entries} payload entr${summary.entries === 1 ? 'y' : 'ies'}`,
  );
}

function betaProvenanceGuard(file, out, digest) {
  const summary = assertReleaseProvenanceStatement(
    JSON.parse(readFileSync(file, 'utf8')),
    digest,
  );
  writeFileSync(out, JSON.stringify(summary.bundle), { mode: 0o600 });
  console.log(
    `PASS the verified ${summary.predicate} bundle binds ${digest}${summary.subject ? ` as ${summary.subject}` : ''}`,
  );
}

function parseFlags(args) {
  const flags = new Map();
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (typeof token !== 'string' || !token.startsWith('--')) {
      throw new Error(`Unexpected argument "${String(token)}".`);
    }
    const value = args[index + 1];
    if (typeof value !== 'string' || value.length === 0) {
      throw new Error(`The ${token} flag requires a value.`);
    }
    flags.set(token, value);
    index += 1;
  }
  return flags;
}

function requireFlag(flags, name) {
  const value = flags.get(name);
  if (typeof value !== 'string') {
    throw new Error(`The ${name} flag is required.`);
  }
  return value;
}

function fail(error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`FAIL ${message}`);
  process.exitCode = 1;
}

function cli() {
  const [mode, ...args] = process.argv.slice(2);
  try {
    if (mode === 'tag-commit') {
      tagCommitGuard(args[0]);
      return;
    }
    if (mode === 'beta-ci') {
      betaCiGuard().catch(fail);
      return;
    }
    const flags = parseFlags(args);
    if (mode === 'beta-authority') {
      betaAuthorityGuard().catch(fail);
      return;
    }
    if (mode === 'beta-image') {
      betaImageGuard(requireFlag(flags, '--tag')).catch(fail);
      return;
    }
    if (mode === 'beta-digest') {
      betaDigestGuard(
        requireFlag(flags, '--tag'),
        requireFlag(flags, '--digest'),
      ).catch(fail);
      return;
    }
    if (mode === 'beta-spdx') {
      betaSpdxGuard(
        requireFlag(flags, '--file'),
        requireFlag(flags, '--digest'),
      );
      return;
    }
    if (mode === 'beta-signature') {
      betaSignatureGuard(
        requireFlag(flags, '--file'),
        requireFlag(flags, '--digest'),
        requireFlag(flags, '--image'),
      );
      return;
    }
    if (mode === 'beta-provenance') {
      betaProvenanceGuard(
        requireFlag(flags, '--file'),
        requireFlag(flags, '--out'),
        requireFlag(flags, '--digest'),
      );
      return;
    }
    if (mode === 'beta-finalisation') {
      assertBetaFinalisation({
        repository: process.env.GITHUB_REPOSITORY,
        tag: process.env.GITHUB_REF_NAME,
        digest: requireFlag(flags, '--digest'),
        verified: requireFlag(flags, '--verified') === 'true',
      });
      console.log('PASS the verified beta tag may be finalised');
      return;
    }
    main();
  } catch (error) {
    fail(error);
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
  cli();
}
