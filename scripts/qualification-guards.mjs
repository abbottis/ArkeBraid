#!/usr/bin/env node
// Fail-closed guards for the one approved candidate OCI qualification run.
//
// Every guard either accepts an exact, trusted value or throws. Nothing here
// prints a credential. The registry and API calls are read-only: the only
// writes in the workflow happen after these guards have passed, and the
// read-only preflight never builds, pushes or signs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

export const CANONICAL_REPOSITORY = 'abbottis/ArkeBraid';
export const CANONICAL_OWNER = 'abbottis';
export const CANONICAL_PACKAGE = 'arkebraid-qualification-private';
export const CANONICAL_IMAGE = `ghcr.io/${CANONICAL_OWNER}/${CANONICAL_PACKAGE}`;
export const SEED_TAG = 'privacy-probe';
// The approved destination is identified at dispatch by the numeric package id
// and the inert seed digest, supplied as guarded strings in the trusted event
// payload. They are compared exactly and never committed or logged: this file
// carries no private destination value. `privacy-probe` is only the public
// locator used to find the inert marker, not the evidence itself.
export const CANONICAL_REF = 'refs/heads/main';
export const CANONICAL_EVENT = 'workflow_dispatch';
export const REQUIRED_CHECK = 'baseline';
export const CI_WORKFLOW_PATH = '.github/workflows/ci.yml';
export const CONTROL_PACKAGE = 'arkebraid';
export const SIGNER_IDENTITY =
  'https://github.com/abbottis/ArkeBraid/.github/workflows/qualify-oci.yml@refs/heads/main';
export const OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const FOREIGN_DIGEST =
  'sha256:c64608b54dec5bbe49f56794129c869a18d3ef81ba20d3f41a4b25787331a475';

// The only predicate the bundle extraction accepts. The SPDX attestation is
// never reused for the offline negative controls, because its subject carries
// the scanned image rather than the published manifest.
export const PROVENANCE_PREDICATE = 'https://slsa.dev/provenance/v1';

export const MANIFEST_MEDIA_TYPES = [
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.v2+json',
];

export const INDEX_MEDIA_TYPES = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
];

const SHA_PATTERN = /^[0-9a-f]{40}$/;
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;
const TAG_PATTERN = /^qualify-[1-9][0-9]*-[1-9][0-9]*$/;

export function requireHexSha(value, label) {
  if (typeof value !== 'string' || !SHA_PATTERN.test(value)) {
    throw new Error(`${label} must be 40 lowercase hexadecimal characters.`);
  }
  return value;
}

export function requireDigest(value, label) {
  if (typeof value !== 'string' || !DIGEST_PATTERN.test(value)) {
    throw new Error(`${label} must be a lowercase sha256 digest.`);
  }
  return value;
}

export function digestHex(digest) {
  return requireDigest(digest, 'digest').slice('sha256:'.length);
}

// The dispatch input is compared, never used as a checkout ref, path or
// command argument. It must equal the trusted run context exactly.
export function assertDispatch({
  repository,
  ref,
  eventName,
  headSha,
  expectedSha,
}) {
  requireHexSha(expectedSha, 'expected_sha');
  requireHexSha(headSha, 'GITHUB_SHA');
  if (repository !== CANONICAL_REPOSITORY) {
    throw new Error('The dispatch repository is not the canonical repository.');
  }
  if (ref !== CANONICAL_REF) {
    throw new Error('The dispatch ref is not the protected main branch.');
  }
  if (eventName !== CANONICAL_EVENT) {
    throw new Error('The dispatch event is not a manual dispatch.');
  }
  if (expectedSha !== headSha) {
    throw new Error('expected_sha does not equal the run commit.');
  }
}

export function assertRevision({ headSha, runSha }) {
  requireHexSha(runSha, 'GITHUB_SHA');
  requireHexSha(headSha, 'checked-out revision');
  if (headSha !== runSha) {
    throw new Error(
      'The checked-out revision does not equal the trusted run commit.',
    );
  }
}

export function assertCandidateTag(tag) {
  if (typeof tag !== 'string' || !TAG_PATTERN.test(tag)) {
    throw new Error(
      'The candidate tag is not a unique, non-versioned run tag of the form qualify-<run>-<attempt>.',
    );
  }
  return tag;
}

export function assertCandidateDigest({ digest, image }) {
  requireDigest(digest, 'candidate digest');
  if (image !== CANONICAL_IMAGE) {
    throw new Error('The candidate image is not the approved namespace.');
  }
}

// The repository package listing route is not the documented route, so absence
// is proven from the exact user package endpoint instead: a known-good public
// package must resolve (auth and transport control), and the qualification
// package must be absent. Any other answer is ambiguous and fails closed.
export function assertControlPackage(packageJson) {
  if (packageJson?.name !== CONTROL_PACKAGE) {
    throw new Error('The control package resolved to a different name.');
  }
  if (packageJson?.package_type !== 'container') {
    throw new Error('The control package is not a container package.');
  }
  if (packageJson?.owner?.login !== CANONICAL_OWNER) {
    throw new Error('The control package has a different owner.');
  }
  if (packageJson?.visibility !== 'public') {
    throw new Error('The control package is not public.');
  }
}

// The destination is identified by its stable numeric package id, so a rename,
// a recreated package or a different target fails closed even when the name and
// visibility still look right.
export function assertPackageId(id) {
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(
      'The destination package has no stable positive numeric id.',
    );
  }
  return id;
}

// The approved identity arrives at dispatch from the trusted event payload,
// never from this repository: a committed constant would publish the private
// package id and the inert seed digest. Both values are guarded strings, are
// compared exactly, and are never logged or written to the summary.
export function assertExpectedPackageId(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) {
    throw new Error(
      'The expected destination package id must be a guarded decimal string.',
    );
  }
  const id = Number(value);
  if (!Number.isSafeInteger(id)) {
    throw new Error('The expected destination package id is out of range.');
  }
  return id;
}

export function assertExpectedSeedDigest(value) {
  return requireDigest(value, 'The expected seed digest');
}

// The inert seed is never pulled or executed. Its digest is the registry's own
// version digest for the fixed tag, so exactly one version must carry it.
export function assertSeededVersion({ versions, tag }) {
  if (!Array.isArray(versions)) {
    throw new Error('The destination version listing is not an array.');
  }
  const matches = versions.filter((version) =>
    Array.isArray(version?.metadata?.container?.tags)
      ? version.metadata.container.tags.includes(tag)
      : false,
  );
  if (matches.length !== 1) {
    throw new Error(
      `Exactly one destination version is tagged ${tag}, found ${matches.length}.`,
    );
  }
  return requireDigest(matches[0]?.name, `the ${tag} manifest digest`);
}

// The qualification tag namespace. Only tags of the form `qualify-<run>-<attempt>`
// count as a publication of the product candidate; OCI signature and referrer
// records carry tags such as `sha256-<digest>.sig`, which are outside this
// namespace and are therefore allowed.
function qualificationTags(version) {
  const tags = version?.metadata?.container?.tags;
  return Array.isArray(tags) ? tags.filter((tag) => TAG_PATTERN.test(tag)) : [];
}

// Exactly one qualification publication is allowed for the whole lifetime of
// the destination. This check runs before the build and again immediately
// before the push, so a second product run cannot reuse the approved
// one-destination/one-publication slot even though the private seed survives a
// successful write.
export function assertNoQualificationTag({ versions }) {
  if (!Array.isArray(versions)) {
    throw new Error('The destination version listing is not an array.');
  }
  const published = versions.filter(
    (version) => qualificationTags(version).length > 0,
  );
  if (published.length > 0) {
    throw new Error(
      `The destination already carries ${published.length} qualification version(s); exactly one qualification publication is allowed.`,
    );
  }
  return true;
}

// The post-push check: exactly one qualification version exists, it carries the
// expected run tag, and its registry digest is the announced candidate digest.
// A second qualification tag, a renamed tag or a digest mismatch fails closed.
export function assertCandidateVersion({ versions, tag, digest }) {
  assertCandidateTag(tag);
  requireDigest(digest, 'candidate digest');
  if (!Array.isArray(versions)) {
    throw new Error('The destination version listing is not an array.');
  }
  const published = versions.filter(
    (version) => qualificationTags(version).length > 0,
  );
  // Every qualification tag counts, including several on one version: two tags
  // on the same manifest are still two publications of the candidate.
  const tags = published.flatMap((version) => qualificationTags(version));
  if (tags.length !== 1) {
    throw new Error(
      `The destination carries ${tags.length} qualification tags instead of exactly one.`,
    );
  }
  const version = published[0];
  if (!tags.includes(tag)) {
    throw new Error(
      'The destination qualification version does not carry the expected run tag.',
    );
  }
  const actual = requireDigest(
    version?.name,
    'the destination qualification version digest',
  );
  if (actual !== digest) {
    throw new Error(
      'The destination qualification version digest does not equal the announced candidate digest.',
    );
  }
  return true;
}

// `requireApproved` is the writing path: the dispatch must carry the expected
// package id and seed digest, and both must match the live destination exactly.
// The read-only preflight leaves it false, so it can prove the destination and
// report only predicates. A supplied approval is checked even in preflight, so
// any drift fails closed before anything can be written.
//
// The approval never travels through the job environment: GitHub prints step env
// values before a step runs, so the expected pair is read from the trusted event
// payload by `approvalFromEvent` instead.
export function assertDestination({
  packageJson,
  seedDigest,
  requireApproved,
  expectedPackageId = null,
  expectedSeedDigest = null,
}) {
  assertPrivatePackage(packageJson);
  const packageId = assertPackageId(packageJson?.id);
  requireDigest(seedDigest, 'destination seed digest');
  if ((expectedPackageId === null) !== (expectedSeedDigest === null)) {
    throw new Error(
      'The destination approval needs both the expected package id and the expected seed digest.',
    );
  }
  if (requireApproved && expectedPackageId === null) {
    throw new Error(
      'The destination approval is missing; refusing to build or publish.',
    );
  }
  if (expectedPackageId !== null && packageId !== expectedPackageId) {
    throw new Error(
      'The destination package id does not equal the expected package id; refusing to continue.',
    );
  }
  if (expectedSeedDigest !== null && seedDigest !== expectedSeedDigest) {
    throw new Error(
      'The destination seed digest does not equal the expected seed digest; refusing to continue.',
    );
  }
  return {
    approval: expectedPackageId === null ? 'discovery' : 'exact',
    packageIdMatched: expectedPackageId !== null,
    seedDigestMatched: expectedSeedDigest !== null,
  };
}

export function assertControlResolved(status) {
  if (status !== 200) {
    throw new Error(
      `The control package resolved with HTTP ${status}; package API access is not proven.`,
    );
  }
}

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

export function assertProtectedMainCheck({ runs, suiteId, sha }) {
  requireHexSha(sha, 'commit');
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
    throw new Error('The protected main check did not succeed.');
  }
  if (run.check_suite?.id !== suiteId) {
    throw new Error('The baseline check does not belong to the protected run.');
  }
}

export function assertPrivatePackage(packageJson) {
  if (packageJson?.name !== CANONICAL_PACKAGE) {
    throw new Error('The resolved package has a different name.');
  }
  if (packageJson?.package_type !== 'container') {
    throw new Error('The resolved package is not a container package.');
  }
  if (packageJson?.owner?.login !== CANONICAL_OWNER) {
    throw new Error('The resolved package has a different owner.');
  }
  if (packageJson?.visibility !== 'private') {
    throw new Error(
      `The qualification package is not private (visibility ${String(packageJson?.visibility)}); refusing to sign.`,
    );
  }
}

// GHCR answers 401 to an unauthenticated manifest request even for a public
// image, so a bare 401 proves nothing. The meaningful pair is: the known public
// image is anonymously redeemable at its exact digest, and the candidate is not.
// Both halves need the anonymous token first, so the token result is part of the
// proof rather than an implementation detail.
export function assertAnonymousTransport(result) {
  if (result?.tokenStatus !== 200 || result?.manifestStatus !== 200) {
    throw new Error(
      `Anonymous access to the known public image returned token HTTP ${String(result?.tokenStatus)} and manifest HTTP ${String(result?.manifestStatus)}; the transport is not proven.`,
    );
  }
}

// Denial is proven only by a real token denial (401/403) or by a successful
// anonymous token followed by a manifest denial (401/403). Anything else — a
// missing token, a 404, a 5xx — is an ambiguity and must fail closed.
export function assertAnonymousDenied(result) {
  const denied = (status) => status === 401 || status === 403;
  if (denied(result?.tokenStatus)) return;
  if (result?.tokenStatus === 200 && denied(result?.manifestStatus)) return;
  throw new Error(
    `Anonymous access to the qualification image returned token HTTP ${String(result?.tokenStatus)} and manifest HTTP ${String(result?.manifestStatus)}, not a denial; refusing to sign.`,
  );
}

export function assertSingleManifest(mediaType) {
  if (INDEX_MEDIA_TYPES.includes(mediaType)) {
    throw new Error(
      'The published artifact is a multi-platform index, not the single-platform manifest this run qualifies.',
    );
  }
  if (!MANIFEST_MEDIA_TYPES.includes(mediaType)) {
    throw new Error(
      `The published artifact has an unexpected manifest media type: ${String(mediaType)}.`,
    );
  }
  return mediaType;
}

export function assertPlatform({ os, architecture }) {
  if (os !== 'linux' || architecture !== 'amd64') {
    throw new Error(
      `The candidate platform is ${String(os)}/${String(architecture)}, not linux/amd64.`,
    );
  }
}

export function assertDigestMatches({ reported, expected }) {
  requireDigest(expected, 'expected digest');
  requireDigest(reported, 'registry digest');
  if (reported !== expected) {
    throw new Error(
      'The registry read-back digest differs from the candidate.',
    );
  }
}

// Syft 1.58.0 emits no documentDescribes field. The described subject is the
// single DESCRIBES relationship, and the image binding is the root package's
// SHA256 checksum plus its purl. Substantive application and operating-system
// packages must also be present.
export function assertSpdxDocument(document, digest) {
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
    throw new Error('The SPDX subject checksum does not equal the candidate.');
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
  if ((purlTypes.get('npm') ?? 0) < 1) {
    throw new Error('The SPDX document has no application packages.');
  }
  if ((purlTypes.get('deb') ?? 0) < 1) {
    throw new Error('The SPDX document has no operating-system packages.');
  }
  if (!JSON.stringify(packages).includes(CANONICAL_PACKAGE)) {
    throw new Error('The SPDX subject does not name the candidate image.');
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

export function assertSignatureBundle(payload, digest) {
  requireDigest(digest, 'candidate digest');
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new Error('The signature payload is not a non-empty array.');
  }
  let bound = 0;
  let namedDigest = false;
  let namedImage = false;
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
        if (typeof value !== 'string') continue;
        if (key === 'docker-manifest-digest') digests.add(value);
      }
    }
    const issuer = entry?.optional?.Issuer;
    if (issuer !== undefined && issuer !== OIDC_ISSUER) {
      throw new Error('The verified signature has a different OIDC issuer.');
    }
    if (digests.has(digest)) namedDigest = true;
    if (images.includes(CANONICAL_IMAGE)) namedImage = true;
    // The image repository and the exact manifest digest must come from the
    // same payload entry: a digest from one signature and a reference from
    // another never prove that this signature covers this image.
    if (digests.has(digest) && images.includes(CANONICAL_IMAGE)) bound += 1;
  }
  if (bound === 0) {
    if (!namedDigest) {
      throw new Error(
        'The verified signature does not bind the candidate digest.',
      );
    }
    if (!namedImage) {
      throw new Error(
        'The verified signature does not name the candidate image.',
      );
    }
    throw new Error(
      'The verified signature binds the candidate digest and image in different payload entries.',
    );
  }
  return { entries: payload.length, bound };
}

function ghJson(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', timeout: 120_000 });
  if (result.error) {
    throw new Error(`gh could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `gh ${String(args[0])} ${String(args[1])} failed with status ${result.status}.`,
    );
  }
  return JSON.parse(result.stdout);
}

// The authenticated version listing of the one approved destination. Paginated
// so a referrer-heavy listing cannot silently truncate the set of qualification
// tags the publication guards inspect.
function destinationVersions() {
  const versions = [];
  for (let page = 1; page <= 10; page += 1) {
    const batch = ghJson([
      'api',
      '--method',
      'GET',
      `users/${CANONICAL_OWNER}/packages/container/${CANONICAL_PACKAGE}/versions?per_page=100&page=${page}`,
    ]);
    if (!Array.isArray(batch)) {
      throw new Error('The destination version listing is not an array.');
    }
    versions.push(...batch);
    if (batch.length < 100) {
      return versions;
    }
  }
  throw new Error(
    'The destination version listing did not terminate within 10 pages.',
  );
}

// The expected approval is read from the trusted event payload, never from the
// job environment: GitHub prints step env values before a step runs. The payload
// is only trusted after it is bound to the canonical repository, ref, event and
// the run commit through the dispatch's own `expected_sha`.
function readEventPayload() {
  if (!process.env.GITHUB_EVENT_PATH) {
    return null;
  }
  return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
}

function assertTrustedDispatchEvent(event) {
  if (event === null || typeof event !== 'object') {
    throw new Error(
      'The trusted dispatch payload is missing, so the destination approval cannot be read.',
    );
  }
  if (process.env.GITHUB_EVENT_NAME !== CANONICAL_EVENT) {
    throw new Error(`The event is not a ${CANONICAL_EVENT} dispatch.`);
  }
  if (process.env.GITHUB_REF !== CANONICAL_REF) {
    throw new Error(`The run is not on the canonical branch ${CANONICAL_REF}.`);
  }
  // The payload ref is accepted only as the canonical branch, in either the
  // short form `main` that workflow_dispatch reports or the full
  // `refs/heads/main`. A tag, a pull-request ref or any other branch is
  // rejected before any value is read from the payload.
  if (event.ref !== CANONICAL_REF && event.ref !== 'main') {
    throw new Error(
      'The dispatch payload ref is not the canonical branch refs/heads/main.',
    );
  }
  if (event.repository?.full_name !== CANONICAL_REPOSITORY) {
    throw new Error(
      'The dispatch payload is not bound to the canonical repository.',
    );
  }
  const inputs = event.inputs ?? event.workflow_dispatch?.inputs;
  if (inputs === null || typeof inputs !== 'object') {
    throw new Error(
      'The dispatch payload carries no workflow_dispatch inputs.',
    );
  }
  if (
    typeof inputs.expected_sha !== 'string' ||
    !SHA_PATTERN.test(inputs.expected_sha)
  ) {
    throw new Error(
      'The dispatch expected_sha is not 40 lowercase hexadecimal characters.',
    );
  }
  if (process.env.GITHUB_SHA !== inputs.expected_sha) {
    throw new Error('The run commit does not equal the dispatch expected_sha.');
  }
  return inputs;
}

// The dispatch input mode must authorise the guard mode: `qualify` is the only
// input that may drive a `require` check, so a read-only preflight dispatch can
// never be promoted into a write by calling the CLI with `--mode require`.
export function approvalFromEvent(mode) {
  const inputs = assertTrustedDispatchEvent(readEventPayload());
  // `require` is the writing path and is authorised only by the `qualify`
  // dispatch input. The read-only `preflight` check accepts either valid
  // dispatch mode, because the preflight job also runs inside an authorised
  // `qualify` run and must not fail before the candidate job. Any other guard
  // mode is refused, so a typo can never widen the authority of a dispatch.
  if (mode !== 'require' && mode !== 'preflight') {
    throw new Error(`Unknown destination mode: ${mode}.`);
  }
  if (mode === 'require' && inputs.mode !== 'qualify') {
    throw new Error(
      'The dispatch mode does not authorise the require destination check.',
    );
  }
  if (inputs.mode !== 'qualify' && inputs.mode !== 'preflight') {
    throw new Error('The dispatch mode is not a known destination mode.');
  }
  return {
    expectedPackageId: optionalApproval(
      inputs.expected_package_id,
      assertExpectedPackageId,
    ),
    expectedSeedDigest: optionalApproval(
      inputs.expected_seed_digest,
      assertExpectedSeedDigest,
    ),
  };
}

function ghStatus(args) {
  const result = spawnSync('gh', args, { encoding: 'utf8', timeout: 120_000 });
  if (result.error) {
    throw new Error(`gh could not start: ${result.error.message}`);
  }
  const stdout = result.stdout ?? '';
  const text = `${stdout}\n${result.stderr ?? ''}`;
  const match =
    /HTTP\/[0-9.]+ ([0-9]{3})/.exec(text) ?? /\bHTTP ([0-9]{3})\b/.exec(text);
  if (!match) {
    throw new Error(
      `gh ${String(args[0])} ${String(args[1])} returned no HTTP status.`,
    );
  }
  const normalized = stdout.replace(/\r\n/g, '\n');
  const separator = normalized.indexOf('\n\n');
  return {
    status: Number(match[1]),
    body: separator === -1 ? '' : normalized.slice(separator + 2),
  };
}

function ghJsonFrom(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} did not return JSON.`);
  }
}

function capture(command, args) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (result.error) {
    throw new Error(`${command} could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${String(args[0])} failed with status ${String(result.status)}.`,
    );
  }
  return result.stdout.trim();
}

// The registry's own manifest bytes are hashed, so the digest is proven against
// what the registry actually serves rather than against a locally recorded
// reference. The bytes are never trimmed.
function registryManifest(digest) {
  requireDigest(digest, 'candidate digest');
  const result = spawnSync(
    'docker',
    [
      'buildx',
      'imagetools',
      'inspect',
      '--raw',
      `${CANONICAL_IMAGE}@${digest}`,
    ],
    { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error) {
    throw new Error(`docker could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `docker buildx imagetools inspect failed with status ${result.status}.`,
    );
  }
  const bytes = result.stdout;
  return {
    digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    mediaType: JSON.parse(bytes.toString('utf8')).mediaType,
  };
}

// An anonymous pull token is requested for the exact repository, then redeemed
// against the exact manifest. The token value is never printed. The Accept
// header carries every media type the exact public control can be served as,
// because the known public v0.3.0 image is an OCI index while the candidate is a
// single image manifest: a narrow Accept header would answer 404 for the index
// and make the transport proof meaningless.
const MANIFEST_ACCEPT = [...MANIFEST_MEDIA_TYPES, ...INDEX_MEDIA_TYPES].join(
  ', ',
);

export async function anonymousManifest(repository, digest) {
  requireDigest(digest, 'manifest digest');
  const tokenUrl = `https://ghcr.io/token?service=ghcr.io&scope=${encodeURIComponent(`repository:${repository}:pull`)}`;
  let tokenResponse;
  try {
    tokenResponse = await fetch(tokenUrl, { redirect: 'error' });
  } catch {
    throw new Error(
      'The anonymous token service could not be reached; failing closed.',
    );
  }
  // The body is read exactly once: a consumed body cannot be re-read.
  const tokenBody = await tokenResponse.text().catch(() => '');
  let token = null;
  if (tokenResponse.status === 200) {
    let parsed;
    try {
      parsed = JSON.parse(tokenBody);
    } catch {
      throw new Error(
        'The anonymous token service returned a malformed token; failing closed.',
      );
    }
    if (typeof parsed?.token !== 'string' || parsed.token.length === 0) {
      throw new Error(
        'The anonymous token service returned no usable token; failing closed.',
      );
    }
    token = parsed.token;
  } else if (tokenResponse.status !== 401 && tokenResponse.status !== 403) {
    // 401/403 is a real token denial and stays a valid denial answer; any other
    // status (timeout, 404, 5xx) is an ambiguity and must fail closed.
    throw new Error(
      `The anonymous token service answered HTTP ${tokenResponse.status}; failing closed.`,
    );
  }
  const headers = { Accept: MANIFEST_ACCEPT };
  if (token) headers.Authorization = `Bearer ${token}`;
  let manifestResponse;
  try {
    manifestResponse = await fetch(
      `https://ghcr.io/v2/${repository}/manifests/${digest}`,
      { headers, redirect: 'error' },
    );
  } catch {
    throw new Error(
      'The registry manifest could not be reached; failing closed.',
    );
  }
  await manifestResponse.arrayBuffer();
  return {
    tokenStatus: tokenResponse.status,
    manifestStatus: manifestResponse.status,
  };
}

function dispatchGuard() {
  assertDispatch({
    repository: process.env.GITHUB_REPOSITORY,
    ref: process.env.GITHUB_REF,
    eventName: process.env.GITHUB_EVENT_NAME,
    headSha: process.env.GITHUB_SHA,
    expectedSha: process.env.EXPECTED_SHA,
  });
  console.log('PASS dispatch context and expected commit are canonical');
}

function revisionGuard(head) {
  assertRevision({ headSha: head, runSha: process.env.GITHUB_SHA });
  console.log('PASS the checked-out revision equals the trusted run commit');
}

function tagGuard(tag) {
  assertCandidateTag(tag);
  console.log('PASS the candidate tag is unique and non-versioned');
}

function candidateGuard(digest) {
  assertCandidateDigest({ digest, image: process.env.QUALIFICATION_IMAGE });
  console.log('PASS the candidate digest and namespace are approved');
}

function ciGuard(sha) {
  const workflowRuns = ghJson([
    'api',
    '--method',
    'GET',
    `repos/${CANONICAL_REPOSITORY}/actions/workflows/ci.yml/runs?event=push&branch=main&head_sha=${sha}&per_page=50`,
  ]).workflow_runs;
  const suiteId = assertProtectedMainRun({ runs: workflowRuns, sha });
  const checkRuns = ghJson([
    'api',
    '--method',
    'GET',
    `repos/${CANONICAL_REPOSITORY}/commits/${sha}/check-runs?per_page=100`,
  ]).check_runs;
  assertProtectedMainCheck({ runs: checkRuns, suiteId, sha });
  console.log(
    `PASS protected main push run and ${REQUIRED_CHECK} check succeeded for ${sha}`,
  );
}

function destinationMode(value) {
  if (value !== 'preflight' && value !== 'require') {
    throw new Error(`Unknown destination mode: ${String(value)}.`);
  }
  return value;
}

// Read-only proof of the one approved destination, reused before the build,
// before the push, before signing and by the hosted verification. `preflight`
// may run without the approval and then only proves the destination
// predicates; `require` is the writing path and demands the expected package id
// and seed digest from the trusted event payload. The seed is never pulled
// or executed: its digest is the registry's own version digest for the tag.
//
// Nothing private is printed: only the predicate names and their booleans, so
// the log is safe on a public repository and the exact id and digest stay in
// the trusted event payload.
async function destinationGuard({
  mode,
  expectedPackageId = null,
  expectedSeedDigest = null,
}) {
  destinationMode(mode);
  const control = ghStatus([
    'api',
    '-i',
    '--method',
    'GET',
    `users/${CANONICAL_OWNER}/packages/container/${CONTROL_PACKAGE}`,
  ]);
  assertControlResolved(control.status);
  assertControlPackage(ghJsonFrom(control.body, 'The control package'));
  const target = ghStatus([
    'api',
    '-i',
    '--method',
    'GET',
    `users/${CANONICAL_OWNER}/packages/container/${CANONICAL_PACKAGE}`,
  ]);
  if (target.status !== 200) {
    throw new Error(
      `The dedicated private destination resolved with HTTP ${target.status}, not 200; the owner must create and approve it before any qualification.`,
    );
  }
  const packageJson = ghJsonFrom(target.body, 'The destination package');
  const versions = destinationVersions();
  const seedDigest = assertSeededVersion({ versions, tag: SEED_TAG });
  const destination = assertDestination({
    packageJson,
    seedDigest,
    requireApproved: mode === 'require',
    expectedPackageId,
    expectedSeedDigest,
  });
  const baseline = await anonymousManifest(
    `${CANONICAL_OWNER}/${CONTROL_PACKAGE}`,
    FOREIGN_DIGEST,
  );
  assertAnonymousTransport(baseline);
  const denied = await anonymousManifest(
    `${CANONICAL_OWNER}/${CANONICAL_PACKAGE}`,
    seedDigest,
  );
  assertAnonymousDenied(denied);
  // Only successful predicates are ever printed as PASS. In discovery mode the
  // approval pair is simply not asserted, so it is reported as SKIP rather than
  // as a failure; an actual mismatch throws before this point.
  const approvalState = destination.approval === 'exact' ? 'PASS' : 'SKIP';
  console.log('PASS public_transport_control');
  console.log('PASS destination_resolved');
  console.log('PASS package_type_container');
  console.log('PASS owner_canonical');
  console.log('PASS name_canonical');
  console.log('PASS visibility_private');
  console.log('PASS package_id_stable');
  console.log('PASS seed_tag_single_version');
  console.log(`${approvalState} package_id_equals_approval`);
  console.log(`${approvalState} seed_digest_equals_approval`);
  console.log('PASS anonymous_denial');
}

async function publishedGuard(digest) {
  requireDigest(digest, 'candidate digest');
  const resolved = ghStatus([
    'api',
    '-i',
    '--method',
    'GET',
    `users/${CANONICAL_OWNER}/packages/container/${CANONICAL_PACKAGE}`,
  ]);
  assertControlResolved(resolved.status);
  assertPrivatePackage(ghJsonFrom(resolved.body, 'The qualification package'));
  const manifest = registryManifest(digest);
  assertDigestMatches({ reported: manifest.digest, expected: digest });
  const mediaType = assertSingleManifest(manifest.mediaType);
  capture('docker', ['pull', `${CANONICAL_IMAGE}@${digest}`]);
  const labels = JSON.parse(
    capture('docker', [
      'image',
      'inspect',
      '--format',
      '{{json .Config.Labels}}',
      `${CANONICAL_IMAGE}@${digest}`,
    ]),
  );
  if (
    labels?.['org.opencontainers.image.revision'] !== process.env.GITHUB_SHA
  ) {
    throw new Error(
      'The candidate image revision label differs from the run commit.',
    );
  }
  const [os, architecture] = capture('docker', [
    'image',
    'inspect',
    '--format',
    '{{.Os}}/{{.Architecture}}',
    `${CANONICAL_IMAGE}@${digest}`,
  ]).split('/');
  assertPlatform({ os, architecture });
  const baseline = await anonymousManifest(
    `${CANONICAL_OWNER}/${CONTROL_PACKAGE}`,
    FOREIGN_DIGEST,
  );
  assertAnonymousTransport(baseline);
  const candidate = await anonymousManifest(
    `${CANONICAL_OWNER}/${CANONICAL_PACKAGE}`,
    digest,
  );
  assertAnonymousDenied(candidate);
  console.log(
    `PASS private ${mediaType} ${digest} is linux/amd64 and anonymously denied`,
  );
}

function spdxGuard(file, digest) {
  const summary = assertSpdxDocument(
    JSON.parse(readFileSync(file, 'utf8')),
    digest,
  );
  console.log(
    `PASS image-derived SPDX binds ${digest} with ${summary.packages} packages (${summary.application} application, ${summary.operatingSystem} operating-system)`,
  );
}

function signatureGuard(file, digest) {
  const summary = assertSignatureBundle(
    JSON.parse(readFileSync(file, 'utf8')),
    digest,
  );
  console.log(
    `PASS the keyless signature binds ${digest} across ${summary.entries} payload entr${summary.entries === 1 ? 'y' : 'ies'}`,
  );
}

// gh 2.107.0 `attestation verify --format json` prints an array whose first
// element carries the hydrated Sigstore bundle as an object. The raw list
// endpoint is deliberately NOT used: `repos/…/attestations/<digest>` answers
// with `bundle: null` plus a temporary signed bundle pointer, and that pointer
// must never be fetched, logged or stored. The bundle is therefore taken only
// from the already-authenticated positive verify result, and it is reused for
// the offline digest negative so that a rejection can only be about the digest
// claim.
export function assertProvenanceStatement(result, digest) {
  requireDigest(digest, 'candidate digest');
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
      'The verified provenance subject does not bind the candidate digest.',
    );
  }
  return {
    predicate: statement.predicateType,
    subject: typeof subjects[0].name === 'string' ? subjects[0].name : null,
    bundle,
  };
}

function provenanceGuard(file, out, digest) {
  const summary = assertProvenanceStatement(
    JSON.parse(readFileSync(file, 'utf8')),
    digest,
  );
  writeFileSync(out, JSON.stringify(summary.bundle), { mode: 0o600 });
  console.log(
    `PASS the verified ${summary.predicate} bundle binds ${digest}${summary.subject ? ` as ${summary.subject}` : ''}`,
  );
}

function expectReject(label, action, pattern) {
  try {
    action();
  } catch (error) {
    assert.match(String(error.message), pattern, `${label} message mismatch`);
    return;
  }
  throw new Error(`${label} was accepted but must be rejected`);
}

function selfTest() {
  const sha = 'a'.repeat(40);
  const other = 'b'.repeat(40);
  const digest = `sha256:${'c'.repeat(64)}`;
  const base = {
    repository: CANONICAL_REPOSITORY,
    ref: CANONICAL_REF,
    eventName: CANONICAL_EVENT,
    headSha: sha,
    expectedSha: sha,
  };
  assertDispatch(base);
  expectReject(
    'wrong expected sha',
    () => assertDispatch({ ...base, expectedSha: other }),
    /does not equal/,
  );
  expectReject(
    'uppercase sha',
    () => assertDispatch({ ...base, expectedSha: 'A'.repeat(40) }),
    /40 lowercase/,
  );
  expectReject(
    'wrong ref',
    () => assertDispatch({ ...base, ref: 'refs/heads/feature' }),
    /protected main/,
  );
  expectReject(
    'wrong repository',
    () => assertDispatch({ ...base, repository: 'evil/ArkeBraid' }),
    /canonical repository/,
  );
  expectReject(
    'wrong event',
    () => assertDispatch({ ...base, eventName: 'push' }),
    /manual dispatch/,
  );
  expectReject(
    'missing sha',
    () => assertDispatch({ ...base, expectedSha: undefined }),
    /40 lowercase/,
  );

  assertRevision({ headSha: sha, runSha: sha });
  expectReject(
    'revision drift',
    () => assertRevision({ headSha: other, runSha: sha }),
    /does not equal/,
  );

  assertCandidateTag('qualify-12345-1');
  expectReject(
    'version tag',
    () => assertCandidateTag('v0.3.0'),
    /non-versioned/,
  );
  expectReject(
    'shared tag',
    () => assertCandidateTag('latest'),
    /non-versioned/,
  );

  assertCandidateDigest({ digest, image: CANONICAL_IMAGE });
  expectReject(
    'foreign namespace',
    () => assertCandidateDigest({ digest, image: 'ghcr.io/evil/x' }),
    /approved namespace/,
  );
  expectReject(
    'short digest',
    () =>
      assertCandidateDigest({
        digest: 'sha256:abc',
        image: CANONICAL_IMAGE,
      }),
    /sha256 digest/,
  );

  assertControlPackage({
    name: CONTROL_PACKAGE,
    package_type: 'container',
    owner: { login: CANONICAL_OWNER },
    visibility: 'public',
  });
  expectReject(
    'control not public',
    () =>
      assertControlPackage({
        name: CONTROL_PACKAGE,
        package_type: 'container',
        owner: { login: CANONICAL_OWNER },
        visibility: 'private',
      }),
    /not public/,
  );
  assertPackageId(4242);
  expectReject(
    'missing package id',
    () => assertPackageId(undefined),
    /numeric id/,
  );
  expectReject('zero package id', () => assertPackageId(0), /numeric id/);
  expectReject(
    'fractional package id',
    () => assertPackageId(1.5),
    /numeric id/,
  );
  const seedVersion = {
    id: 7,
    name: digest,
    metadata: { container: { tags: [SEED_TAG] } },
  };
  assert.equal(
    assertSeededVersion({ versions: [seedVersion], tag: SEED_TAG }),
    digest,
  );
  expectReject(
    'seed tag absent',
    () => assertSeededVersion({ versions: [], tag: SEED_TAG }),
    /Exactly one destination version/,
  );
  expectReject(
    'seed tag duplicated',
    () =>
      assertSeededVersion({
        versions: [seedVersion, seedVersion],
        tag: SEED_TAG,
      }),
    /Exactly one destination version/,
  );
  expectReject(
    'seed version not a digest',
    () =>
      assertSeededVersion({
        versions: [{ ...seedVersion, name: SEED_TAG }],
        tag: SEED_TAG,
      }),
    /sha256 digest/,
  );
  expectReject(
    'version listing not an array',
    () => assertSeededVersion({ versions: {}, tag: SEED_TAG }),
    /not an array/,
  );
  assertControlResolved(200);
  expectReject(
    'control unresolved',
    () => assertControlResolved(404),
    /not proven/,
  );

  const protectedRun = {
    path: CI_WORKFLOW_PATH,
    event: 'push',
    head_branch: 'main',
    head_sha: sha,
    status: 'completed',
    conclusion: 'success',
    check_suite_id: 7,
  };
  assert.equal(assertProtectedMainRun({ runs: [protectedRun], sha }), 7);
  expectReject(
    'pr run',
    () =>
      assertProtectedMainRun({
        runs: [{ ...protectedRun, event: 'pull_request' }],
        sha,
      }),
    /protected main push run/,
  );
  expectReject(
    'stale run',
    () =>
      assertProtectedMainRun({
        runs: [{ ...protectedRun, head_sha: other }],
        sha,
      }),
    /protected main push run/,
  );
  expectReject(
    'failed run',
    () =>
      assertProtectedMainRun({
        runs: [{ ...protectedRun, conclusion: 'failure' }],
        sha,
      }),
    /did not succeed/,
  );
  expectReject(
    'null suite',
    () =>
      assertProtectedMainRun({
        runs: [{ ...protectedRun, check_suite_id: null }],
        sha,
      }),
    /no usable check suite/,
  );

  const checkRuns = [
    {
      name: REQUIRED_CHECK,
      app: { slug: 'github-actions' },
      status: 'completed',
      conclusion: 'success',
      check_suite: { id: 7 },
    },
  ];
  assertProtectedMainCheck({ runs: checkRuns, suiteId: 7, sha });
  expectReject(
    'baseline in another suite',
    () => assertProtectedMainCheck({ runs: checkRuns, suiteId: 8, sha }),
    /another suite|does not belong/,
  );
  expectReject(
    'duplicate baseline',
    () =>
      assertProtectedMainCheck({
        runs: [checkRuns[0], checkRuns[0]],
        suiteId: 7,
        sha,
      }),
    /Exactly one/,
  );

  assertPrivatePackage({
    name: CANONICAL_PACKAGE,
    package_type: 'container',
    owner: { login: CANONICAL_OWNER },
    visibility: 'private',
  });
  expectReject(
    'public package',
    () =>
      assertPrivatePackage({
        name: CANONICAL_PACKAGE,
        package_type: 'container',
        owner: { login: CANONICAL_OWNER },
        visibility: 'public',
      }),
    /not private/,
  );
  expectReject(
    'unknown visibility',
    () =>
      assertPrivatePackage({
        name: CANONICAL_PACKAGE,
        package_type: 'container',
        owner: { login: CANONICAL_OWNER },
      }),
    /not private/,
  );

  const destinationPackage = {
    id: 4242,
    name: CANONICAL_PACKAGE,
    package_type: 'container',
    owner: { login: CANONICAL_OWNER },
    visibility: 'private',
  };
  assert.deepEqual(
    assertDestination({
      packageJson: destinationPackage,
      seedDigest: digest,
      requireApproved: false,
    }),
    {
      approval: 'discovery',
      packageIdMatched: false,
      seedDigestMatched: false,
    },
  );
  assert.deepEqual(
    assertDestination({
      packageJson: destinationPackage,
      seedDigest: digest,
      requireApproved: false,
      expectedPackageId: 4242,
      expectedSeedDigest: digest,
    }),
    { approval: 'exact', packageIdMatched: true, seedDigestMatched: true },
  );
  assert.deepEqual(
    assertDestination({
      packageJson: destinationPackage,
      seedDigest: digest,
      requireApproved: true,
      expectedPackageId: 4242,
      expectedSeedDigest: digest,
    }),
    { approval: 'exact', packageIdMatched: true, seedDigestMatched: true },
  );
  expectReject(
    'destination not private',
    () =>
      assertDestination({
        packageJson: { ...destinationPackage, visibility: 'public' },
        seedDigest: digest,
        requireApproved: false,
      }),
    /not private/,
  );
  expectReject(
    'destination id drift',
    () =>
      assertDestination({
        packageJson: destinationPackage,
        seedDigest: digest,
        requireApproved: false,
        expectedPackageId: 99,
        expectedSeedDigest: digest,
      }),
    /does not equal the expected package id/,
  );
  expectReject(
    'destination seed drift',
    () =>
      assertDestination({
        packageJson: destinationPackage,
        seedDigest: digest,
        requireApproved: false,
        expectedPackageId: 4242,
        expectedSeedDigest: `sha256:${'d'.repeat(64)}`,
      }),
    /does not equal the expected seed digest/,
  );
  expectReject(
    'partial destination approval',
    () =>
      assertDestination({
        packageJson: destinationPackage,
        seedDigest: digest,
        requireApproved: false,
        expectedPackageId: 4242,
      }),
    /needs both the expected package id/,
  );
  expectReject(
    'unapproved destination write',
    () =>
      assertDestination({
        packageJson: destinationPackage,
        seedDigest: digest,
        requireApproved: true,
      }),
    /approval is missing/,
  );

  const qualificationVersion = {
    id: 8,
    name: digest,
    metadata: { container: { tags: ['qualify-12345-1'] } },
  };
  const referrerVersion = {
    id: 9,
    name: `sha256:${'e'.repeat(64)}`,
    metadata: { container: { tags: [`sha256-${'e'.repeat(64)}.sig`] } },
  };
  // Two qualification tags on one manifest are still two publications.
  const doubleTagVersion = {
    id: 10,
    name: digest,
    metadata: {
      container: { tags: ['qualify-12345-1', 'qualify-12346-1'] },
    },
  };
  assert.equal(
    assertNoQualificationTag({
      versions: [seedVersion, referrerVersion],
    }),
    true,
  );
  expectReject(
    'qualification publication already present',
    () =>
      assertNoQualificationTag({
        versions: [seedVersion, qualificationVersion],
      }),
    /exactly one qualification publication/,
  );
  expectReject(
    'publication listing not an array',
    () => assertNoQualificationTag({ versions: {} }),
    /not an array/,
  );
  assert.equal(
    assertCandidateVersion({
      versions: [seedVersion, qualificationVersion],
      tag: 'qualify-12345-1',
      digest,
    }),
    true,
  );
  expectReject(
    'candidate version missing',
    () =>
      assertCandidateVersion({
        versions: [seedVersion],
        tag: 'qualify-12345-1',
        digest,
      }),
    /exactly one/,
  );
  expectReject(
    'second qualification version',
    () =>
      assertCandidateVersion({
        versions: [qualificationVersion, qualificationVersion],
        tag: 'qualify-12345-1',
        digest,
      }),
    /exactly one/,
  );
  expectReject(
    'two qualification tags on one version',
    () =>
      assertCandidateVersion({
        versions: [seedVersion, doubleTagVersion],
        tag: 'qualify-12345-1',
        digest,
      }),
    /instead of exactly one/,
  );
  expectReject(
    'candidate run tag renamed',
    () =>
      assertCandidateVersion({
        versions: [qualificationVersion],
        tag: 'qualify-99999-1',
        digest,
      }),
    /expected run tag/,
  );
  expectReject(
    'candidate digest drift',
    () =>
      assertCandidateVersion({
        versions: [qualificationVersion],
        tag: 'qualify-12345-1',
        digest: `sha256:${'d'.repeat(64)}`,
      }),
    /does not equal the announced candidate digest/,
  );
  expectReject(
    'candidate listing not an array',
    () =>
      assertCandidateVersion({
        versions: {},
        tag: 'qualify-12345-1',
        digest,
      }),
    /not an array/,
  );

  const eventPath = `${tmpdir()}/qualification-approval-${process.pid}.json`;
  const trustedEvent = (overrides = {}) => ({
    repository: { full_name: CANONICAL_REPOSITORY },
    ref: CANONICAL_REF,
    inputs: {
      expected_sha: sha,
      mode: 'qualify',
      expected_package_id: '4242',
      expected_seed_digest: digest,
    },
    ...overrides,
  });
  const withEnv = (values, action) => {
    const saved = Object.fromEntries(
      Object.keys(values).map((key) => [key, process.env[key]]),
    );
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    try {
      return action();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  };
  const dispatchEnv = {
    GITHUB_EVENT_NAME: CANONICAL_EVENT,
    GITHUB_REF: CANONICAL_REF,
    GITHUB_SHA: sha,
  };
  const publishEvent = (payload) => {
    writeFileSync(eventPath, JSON.stringify(payload), { mode: 0o600 });
    return { ...dispatchEnv, GITHUB_EVENT_PATH: eventPath };
  };
  assert.deepEqual(
    withEnv(publishEvent(trustedEvent()), () => approvalFromEvent('require')),
    { expectedPackageId: 4242, expectedSeedDigest: digest },
  );
  // The actual dispatch matrix: the read-only `preflight` check must accept
  // either valid dispatch mode, because the preflight job also runs inside an
  // authorised `qualify` run and must not fail before the candidate job. Only
  // `require` is restricted to the `qualify` dispatch.
  const approvalMatrix = [
    ['preflight dispatch, preflight check', 'preflight', 'preflight', true],
    ['qualify dispatch, preflight check', 'qualify', 'preflight', true],
    ['preflight dispatch, require check', 'preflight', 'require', false],
    ['qualify dispatch, require check', 'qualify', 'require', true],
  ];
  for (const [label, dispatchMode, guardMode, allowed] of approvalMatrix) {
    const payload = trustedEvent({
      inputs: { ...trustedEvent().inputs, mode: dispatchMode },
    });
    if (allowed) {
      assert.deepEqual(
        withEnv(publishEvent(payload), () => approvalFromEvent(guardMode)),
        { expectedPackageId: 4242, expectedSeedDigest: digest },
        `${label} should be allowed`,
      );
    } else {
      expectReject(
        label,
        () =>
          withEnv(publishEvent(payload), () => approvalFromEvent(guardMode)),
        /does not authorise the require destination check/,
      );
    }
  }
  // The short branch form that workflow_dispatch reports is accepted too.
  assert.deepEqual(
    withEnv(publishEvent(trustedEvent({ ref: 'main' })), () =>
      approvalFromEvent('require'),
    ),
    { expectedPackageId: 4242, expectedSeedDigest: digest },
  );
  expectReject(
    'run outside the canonical branch',
    () =>
      withEnv(
        { ...publishEvent(trustedEvent()), GITHUB_REF: 'refs/heads/feature' },
        () => approvalFromEvent('require'),
      ),
    /not on the canonical branch refs\/heads\/main/,
  );
  expectReject(
    'payload ref is a tag',
    () =>
      withEnv(publishEvent(trustedEvent({ ref: 'refs/tags/v1.0.0' })), () =>
        approvalFromEvent('require'),
      ),
    /not the canonical branch refs\/heads\/main/,
  );
  expectReject(
    'unknown destination mode',
    () =>
      withEnv(publishEvent(trustedEvent()), () => approvalFromEvent('bogus')),
    /Unknown destination mode: bogus/,
  );
  expectReject(
    'approval from a foreign repository',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({ repository: { full_name: 'evil/ArkeBraid' } }),
        ),
        () => approvalFromEvent('require'),
      ),
    /not bound to the canonical repository/,
  );
  expectReject(
    'approval from a foreign ref',
    () =>
      withEnv(publishEvent(trustedEvent({ ref: 'refs/heads/feature' })), () =>
        approvalFromEvent('require'),
      ),
    /not the canonical branch refs\/heads\/main/,
  );
  expectReject(
    'approval from another commit',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: { ...trustedEvent().inputs, expected_sha: other },
          }),
        ),
        () => approvalFromEvent('require'),
      ),
    /does not equal the dispatch expected_sha/,
  );
  expectReject(
    'approval from a malformed package id',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: { ...trustedEvent().inputs, expected_package_id: '0' },
          }),
        ),
        () => approvalFromEvent('require'),
      ),
    /guarded decimal string/,
  );
  expectReject(
    'dispatch without inputs',
    () =>
      withEnv(publishEvent(trustedEvent({ inputs: undefined })), () =>
        approvalFromEvent('require'),
      ),
    /carries no workflow_dispatch inputs/,
  );
  expectReject(
    'require without any approval',
    () =>
      withEnv({ GITHUB_EVENT_PATH: undefined }, () =>
        resolveApproval('require'),
      ),
    /No trusted dispatch payload/,
  );
  assert.deepEqual(
    withEnv({ GITHUB_EVENT_PATH: undefined }, () =>
      resolveApproval('preflight'),
    ),
    { expectedPackageId: null, expectedSeedDigest: null },
  );
  expectReject(
    'partial approval pair',
    () =>
      assertDestination({
        packageJson: destinationPackage,
        seedDigest: digest,
        requireApproved: true,
        expectedPackageId: 4242,
        expectedSeedDigest: null,
      }),
    /needs both the expected package id/,
  );
  unlinkSync(eventPath);

  assert.equal(assertExpectedPackageId('4242'), 4242);
  for (const rejected of ['', '0', '04242', '-7', '42 ', '4.2', 'abc', '1e3']) {
    expectReject(
      `expected package id ${JSON.stringify(rejected)}`,
      () => assertExpectedPackageId(rejected),
      /guarded decimal string/,
    );
  }
  expectReject(
    'expected package id out of range',
    () => assertExpectedPackageId('9'.repeat(19)),
    /out of range/,
  );
  assert.equal(assertExpectedSeedDigest(digest), digest);
  for (const rejected of [
    '',
    digest.toUpperCase(),
    digest.slice(7),
    digest.replace('sha256:', 'sha512:'),
  ]) {
    expectReject(
      'expected seed digest rejected',
      () => assertExpectedSeedDigest(rejected),
      /lowercase sha256 digest/,
    );
  }

  assertAnonymousTransport({ tokenStatus: 200, manifestStatus: 200 });
  expectReject(
    'public transport denied',
    () => assertAnonymousTransport({ tokenStatus: 200, manifestStatus: 401 }),
    /transport is not proven/,
  );
  expectReject(
    'public token not redeemed',
    () => assertAnonymousTransport({ tokenStatus: 403, manifestStatus: 404 }),
    /transport is not proven/,
  );
  assertAnonymousDenied({ tokenStatus: 401, manifestStatus: 404 });
  assertAnonymousDenied({ tokenStatus: 403, manifestStatus: 404 });
  assertAnonymousDenied({ tokenStatus: 200, manifestStatus: 401 });
  assertAnonymousDenied({ tokenStatus: 200, manifestStatus: 403 });
  expectReject(
    'anonymous allowed',
    () => assertAnonymousDenied({ tokenStatus: 200, manifestStatus: 200 }),
    /not a denial/,
  );
  expectReject(
    'anonymous missing token',
    () => assertAnonymousDenied({ tokenStatus: 200, manifestStatus: 404 }),
    /not a denial/,
  );
  expectReject(
    'ambiguous status',
    () => assertAnonymousDenied({ tokenStatus: 500, manifestStatus: 500 }),
    /not a denial/,
  );
  expectReject(
    'ambiguous token 404',
    () => assertAnonymousDenied({ tokenStatus: 404, manifestStatus: 404 }),
    /not a denial/,
  );

  assertSingleManifest('application/vnd.oci.image.manifest.v1+json');
  expectReject(
    'index artifact',
    () => assertSingleManifest('application/vnd.oci.image.index.v1+json'),
    /multi-platform index/,
  );
  expectReject(
    'unknown media type',
    () => assertSingleManifest('text/plain'),
    /unexpected manifest media type/,
  );

  assertPlatform({ os: 'linux', architecture: 'amd64' });
  expectReject(
    'wrong platform',
    () => assertPlatform({ os: 'linux', architecture: 'arm64' }),
    /not linux\/amd64/,
  );

  assertDigestMatches({ reported: digest, expected: digest });
  expectReject(
    'digest drift',
    () =>
      assertDigestMatches({
        reported: `sha256:${'d'.repeat(64)}`,
        expected: digest,
      }),
    /differs/,
  );

  const spdx = {
    spdxVersion: 'SPDX-2.3',
    packages: [
      {
        SPDXID: 'SPDXRef-DocumentRoot-Image',
        name: CANONICAL_IMAGE,
        primaryPackagePurpose: 'CONTAINER',
        checksums: [{ algorithm: 'SHA256', checksumValue: digestHex(digest) }],
        externalRefs: [
          {
            referenceType: 'purl',
            referenceLocator: `pkg:oci/${CANONICAL_PACKAGE}@sha256%3A${digestHex(digest)}?arch=amd64`,
          },
        ],
      },
      {
        SPDXID: 'SPDXRef-Package-npm-app',
        name: '@arkebraid/contracts',
        externalRefs: [
          {
            referenceType: 'purl',
            referenceLocator: 'pkg:npm/%40arkebraid/contracts@0.3.0',
          },
        ],
      },
      {
        SPDXID: 'SPDXRef-Package-deb-libc',
        name: 'libc6',
        externalRefs: [
          { referenceType: 'purl', referenceLocator: 'pkg:deb/bookworm/libc6' },
        ],
      },
    ],
    relationships: [
      {
        spdxElementId: 'SPDXRef-DOCUMENT',
        relatedSpdxElement: 'SPDXRef-DocumentRoot-Image',
        relationshipType: 'DESCRIBES',
      },
      {
        spdxElementId: 'SPDXRef-DOCUMENT',
        relatedSpdxElement: 'SPDXRef-Package-npm-app',
        relationshipType: 'CONTAINS',
      },
    ],
  };
  assertSpdxDocument(spdx, digest);
  // Syft 1.58.0 emits no documentDescribes, so that field must not be what the
  // guard depends on; the DESCRIBES relationship is authoritative.
  assertSpdxDocument({ ...spdx, documentDescribes: null }, digest);
  expectReject(
    'spdx no describes relationship',
    () =>
      assertSpdxDocument(
        {
          ...spdx,
          relationships: spdx.relationships.filter(
            (entry) => entry.relationshipType !== 'DESCRIBES',
          ),
        },
        digest,
      ),
    /DESCRIBES relationships/,
  );
  expectReject(
    'spdx two subjects',
    () =>
      assertSpdxDocument(
        {
          ...spdx,
          relationships: [
            ...spdx.relationships,
            {
              spdxElementId: 'SPDXRef-DOCUMENT',
              relatedSpdxElement: 'SPDXRef-Package-npm-app',
              relationshipType: 'DESCRIBES',
            },
          ],
        },
        digest,
      ),
    /DESCRIBES relationships/,
  );
  expectReject(
    'spdx checksum drift',
    () =>
      assertSpdxDocument(
        {
          ...spdx,
          packages: [
            {
              ...spdx.packages[0],
              checksums: [
                { algorithm: 'SHA256', checksumValue: 'f'.repeat(64) },
              ],
            },
            ...spdx.packages.slice(1),
          ],
        },
        digest,
      ),
    /checksum does not equal/,
  );
  expectReject(
    'spdx no os packages',
    () =>
      assertSpdxDocument(
        { ...spdx, packages: spdx.packages.slice(0, 2) },
        digest,
      ),
    /no operating-system packages/,
  );
  expectReject(
    'spdx no app packages',
    () =>
      assertSpdxDocument(
        { ...spdx, packages: [spdx.packages[0], spdx.packages[2]] },
        digest,
      ),
    /no application packages/,
  );

  // The transformed OCI bundle: an array, critical.image carries the digest,
  // and Optional.Subject/Issuer may be absent.
  const transformed = [
    {
      critical: {
        identity: { 'docker-reference': `${CANONICAL_IMAGE}@${digest}` },
        image: { 'docker-manifest-digest': digest },
        type: 'https://sigstore.dev/cosign/sign/v1',
      },
      optional: { Subject: [{ digest: { sha256: digestHex(digest) } }] },
    },
  ];
  assert.equal(assertSignatureBundle(transformed, digest).entries, 1);

  const legacy = [
    {
      critical: {
        identity: {
          'docker-reference': `${CANONICAL_IMAGE}@${digest}`,
          'docker-manifest-digest': digest,
        },
        type: 'cosign container image signature',
      },
      optional: { Issuer: OIDC_ISSUER, Repository: CANONICAL_REPOSITORY },
    },
  ];
  assert.equal(assertSignatureBundle(legacy, digest).entries, 1);

  expectReject(
    'signature single object',
    () => assertSignatureBundle(transformed[0], digest),
    /not a non-empty array/,
  );
  expectReject(
    'signature empty array',
    () => assertSignatureBundle([], digest),
    /not a non-empty array/,
  );
  expectReject(
    'signature digest drift',
    () => assertSignatureBundle(transformed, `sha256:${'e'.repeat(64)}`),
    /does not bind the candidate digest/,
  );
  expectReject(
    'signature issuer drift',
    () =>
      assertSignatureBundle(
        [{ ...legacy[0], optional: { Issuer: 'https://x.test' } }],
        digest,
      ),
    /different OIDC issuer/,
  );
  expectReject(
    'signature critical type drift',
    () =>
      assertSignatureBundle(
        [
          {
            ...transformed[0],
            critical: { ...transformed[0].critical, type: 'other' },
          },
        ],
        digest,
      ),
    /unexpected critical type/,
  );
  expectReject(
    'signature image drift',
    () =>
      assertSignatureBundle(
        [
          {
            ...transformed[0],
            critical: {
              ...transformed[0].critical,
              identity: { 'docker-reference': 'ghcr.io/evil/x@' + digest },
            },
          },
        ],
        digest,
      ),
    /does not name the candidate image/,
  );
  expectReject(
    'signature digest and image split across entries',
    () =>
      assertSignatureBundle(
        [
          {
            critical: {
              identity: { 'docker-reference': 'ghcr.io/evil/x@' + digest },
              image: { 'docker-manifest-digest': digest },
              type: 'https://sigstore.dev/cosign/sign/v1',
            },
          },
          {
            critical: {
              identity: {
                'docker-reference': `${CANONICAL_IMAGE}@${'f'.repeat(64)}`,
              },
              type: 'https://sigstore.dev/cosign/sign/v1',
            },
          },
        ],
        digest,
      ),
    /different payload entries/,
  );
  expectReject(
    'signature digest and image split with a wrong image',
    () =>
      assertSignatureBundle(
        [
          {
            critical: {
              image: { 'docker-manifest-digest': digest },
              type: 'https://sigstore.dev/cosign/sign/v1',
            },
          },
          {
            critical: {
              identity: { 'docker-reference': 'ghcr.io/evil/x@' + digest },
              type: 'https://sigstore.dev/cosign/sign/v1',
            },
          },
        ],
        digest,
      ),
    /does not name the candidate image/,
  );

  // The trusted positive verify result is the only bundle source. The raw
  // attestation listing is never used: it carries a temporary signed bundle
  // pointer instead of a bundle object.
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: CANONICAL_IMAGE, digest: { sha256: digestHex(digest) } }],
    predicateType: PROVENANCE_PREDICATE,
    predicate: { buildDefinition: {}, runDetails: {} },
  };
  const provenanceResult = [
    {
      attestation: {
        bundle: {
          mediaType: 'application/vnd.dev.sigstore.bundle.v0.3+json',
          dsseEnvelope: {
            payloadType: 'application/vnd.in-toto+json',
            payload: Buffer.from(JSON.stringify(statement), 'utf8').toString(
              'base64',
            ),
          },
        },
      },
    },
  ];
  assert.equal(
    assertProvenanceStatement(provenanceResult, digest).predicate,
    PROVENANCE_PREDICATE,
  );
  assert.equal(
    assertProvenanceStatement({ verificationResults: provenanceResult }, digest)
      .subject,
    CANONICAL_IMAGE,
  );
  expectReject(
    'provenance not an array',
    () => assertProvenanceStatement({}, digest),
    /not a non-empty array/,
  );
  expectReject(
    'provenance empty array',
    () => assertProvenanceStatement([], digest),
    /not a non-empty array/,
  );
  expectReject(
    'provenance null bundle',
    () =>
      assertProvenanceStatement([{ attestation: { bundle: null } }], digest),
    /no hydrated bundle/,
  );
  expectReject(
    'provenance bundle pointer',
    () =>
      assertProvenanceStatement(
        [{ attestation: { bundle: 'https://example.invalid/bundle' } }],
        digest,
      ),
    /no hydrated bundle/,
  );
  expectReject(
    'provenance no payload',
    () => assertProvenanceStatement([{ attestation: { bundle: {} } }], digest),
    /no DSSE payload/,
  );
  expectReject(
    'provenance payload not json',
    () =>
      assertProvenanceStatement(
        [
          {
            attestation: {
              bundle: { dsseEnvelope: { payload: 'bm90IGpzb24=' } },
            },
          },
        ],
        digest,
      ),
    /not a JSON statement/,
  );
  expectReject(
    'provenance predicate drift',
    () =>
      assertProvenanceStatement(
        [
          {
            attestation: {
              bundle: {
                dsseEnvelope: {
                  payload: Buffer.from(
                    JSON.stringify({ ...statement, predicateType: 'other' }),
                    'utf8',
                  ).toString('base64'),
                },
              },
            },
          },
        ],
        digest,
      ),
    /unexpected predicate/,
  );
  expectReject(
    'provenance two subjects',
    () =>
      assertProvenanceStatement(
        [
          {
            attestation: {
              bundle: {
                dsseEnvelope: {
                  payload: Buffer.from(
                    JSON.stringify({
                      ...statement,
                      subject: [...statement.subject, statement.subject[0]],
                    }),
                    'utf8',
                  ).toString('base64'),
                },
              },
            },
          },
        ],
        digest,
      ),
    /exactly one subject/,
  );
  expectReject(
    'provenance subject drift',
    () =>
      assertProvenanceStatement(
        [
          {
            attestation: {
              bundle: {
                dsseEnvelope: {
                  payload: Buffer.from(
                    JSON.stringify({
                      ...statement,
                      subject: [
                        {
                          name: CANONICAL_IMAGE,
                          digest: { sha256: 'f'.repeat(64) },
                        },
                      ],
                    }),
                    'utf8',
                  ).toString('base64'),
                },
              },
            },
          },
        ],
        digest,
      ),
    /does not bind the candidate digest/,
  );

  console.log('PASS qualification guards rejected every synthetic bypass');
}

function argument(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

// The shell always passes the variable, even when the dispatch left the input
// blank, so an empty string means "not supplied" rather than an empty approval.
function optionalApproval(value, parse) {
  if (value === undefined || value === '') {
    return null;
  }
  return parse(value);
}

// Explicit arguments exist only for offline probes: when either is supplied the
// event payload is not consulted, so a local run can exercise a guard without a
// dispatch. In the workflow no argument is ever passed, so the approval always
// comes from the trusted event payload.
function resolveApproval(mode) {
  const expectedPackageId = optionalApproval(
    argument('expected-package-id'),
    assertExpectedPackageId,
  );
  const expectedSeedDigest = optionalApproval(
    argument('expected-seed-digest'),
    assertExpectedSeedDigest,
  );
  if (expectedPackageId !== null || expectedSeedDigest !== null) {
    return { expectedPackageId, expectedSeedDigest };
  }
  if (process.env.GITHUB_EVENT_PATH === undefined) {
    if (mode === 'require') {
      throw new Error(
        'No trusted dispatch payload and no explicit destination approval; refusing to continue.',
      );
    }
    return { expectedPackageId: null, expectedSeedDigest: null };
  }
  return approvalFromEvent(mode);
}

async function main() {
  const [command] = process.argv.slice(2);
  switch (command) {
    case 'dispatch':
      dispatchGuard();
      return;
    case 'revision':
      revisionGuard(argument('head'));
      return;
    case 'tag':
      tagGuard(argument('tag'));
      return;
    case 'candidate':
      candidateGuard(argument('digest'));
      return;
    case 'ci-check':
      ciGuard(argument('sha'));
      return;
    case 'destination':
      await destinationGuard({
        mode: argument('mode') ?? 'preflight',
        ...resolveApproval(argument('mode') ?? 'preflight'),
      });
      return;
    case 'no-qualification-tag':
      assertNoQualificationTag({ versions: destinationVersions() });
      console.log(
        'PASS no destination version carries a qualification tag yet',
      );
      return;
    case 'candidate-version':
      assertCandidateVersion({
        versions: destinationVersions(),
        tag: argument('tag'),
        digest: argument('digest'),
      });
      console.log(
        'PASS exactly the expected run tag resolves to the candidate digest',
      );
      return;
    case 'published':
      await publishedGuard(argument('digest'));
      return;
    case 'spdx':
      spdxGuard(argument('file'), argument('digest'));
      return;
    case 'signature':
      signatureGuard(argument('file'), argument('digest'));
      return;
    case 'provenance':
      provenanceGuard(argument('file'), argument('out'), argument('digest'));
      return;
    case 'self-test':
      selfTest();
      return;
    default:
      throw new Error(`Unknown guard command: ${String(command)}`);
  }
}

// Only run the CLI when this file is executed directly, so the exported guards
// can be imported by a focused local check without a spurious command error.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(`FAIL ${error?.message ?? error}`);
    process.exitCode = 1;
  });
}
