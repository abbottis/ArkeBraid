#!/usr/bin/env node
// Fail-closed guards for the one approved candidate OCI qualification run.
//
// Every guard either accepts an exact, trusted value or throws. Nothing here
// prints a credential. The registry and API calls are read-only: the only
// writes in the workflow happen after these guards have passed, and the
// read-only preflight never builds, pushes or signs.
//
// The replacement path is a separate, explicitly dispatched mode for exactly one
// fresh qualification in the same destination after a prior run failed before
// signing. It admits the exact failed run, its terminal attempt, its protected
// main commit, its exact `qualify-<run>-<attempt>` tag and its approved digest
// through the trusted API and the authenticated version listing, proves that the
// destination still carries exactly the approved prior version, and refuses any
// other qualification-like tag, extra product, missing seed, mixed mode, drift
// or concurrent publication. The approved prior artifact is never overwritten or
// deleted: the replacement adds one new version beside it.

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
export const CANONICAL_WORKFLOW_PATH = '.github/workflows/qualify-oci.yml';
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
const DECIMAL_PATTERN = /^[1-9][0-9]{0,18}$/;
// OCI signature and referrer records are stored as separate versions with tags
// such as `sha256-<digest>.sig`, `.att` and `.sbom`. They are outside the
// qualification tag namespace and are therefore allowed.
const REFERRER_TAG_PATTERN = /^[a-z][a-z0-9]*-[0-9a-f]{32,}\.(?:sig|att|sbom)$/;
// Cosign v3.1.7 defaults `--new-bundle-format` to true and signs in the OCI 1.1
// referrers mode, so one successful `cosign sign` can add an untagged bundle
// manifest and, where the registry has no referrers API, a fallback index tagged
// exactly `sha256-<digest>` with no suffix. Those are sidecar records, never
// products, and only the post-sign read-only phase may tolerate them.
const SIDECAR_TAG_PATTERN = /^[a-z0-9]+-[0-9a-f]{64}(?:\.[a-z0-9]+)?$/;
const REPLACEMENT_KEYS = [
  'replacement_run',
  'replacement_attempt',
  'replacement_tag',
  'replacement_digest',
  'replacement_commit',
];
// A run that is still queued or running is an active publication: the
// concurrency group serialises the destination, so a sibling in any of these
// states means this run must not publish.
const ACTIVE_RUN_STATUSES = new Set([
  'queued',
  'in_progress',
  'waiting',
  'requested',
  'pending',
]);
// The prior attempt is bound to the jobs that actually ran, not to a generic
// failed conclusion. The four job names are immutable evidence of the prior
// revision; the SBOM/sign step was renamed by the registry-source fix, so both
// revisions' names are accepted for the step that must have failed, and the two
// attestation steps must have been skipped.
const PRIOR_JOB_NAMES = {
  preflight: 'Preflight the approved private destination (read-only)',
  qualify: 'Build, smoke and publish the candidate',
  sign: 'Sign and attest the immutable candidate',
  verify: 'Verify the result from a read-only job',
};
const PRIOR_SIGN_STEP_NAMES = new Set([
  'Pull, describe, sign and attest the candidate',
  'Describe the candidate, sign and attest it',
]);
const PRIOR_ATTEST_STEP_NAMES = new Set([
  'Attest the SLSA build provenance',
  'Attest the image-derived SPDX document',
]);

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

// ---------------------------------------------------------------------------
// Replacement admission
//
// The replacement is admitted from the trusted event payload only. Every value
// is a guarded string, is compared exactly and is never printed, never mapped
// into step env and never interpolated into a shell command.
// ---------------------------------------------------------------------------

export function assertReplacementRunId(value) {
  if (typeof value !== 'string' || !DECIMAL_PATTERN.test(value)) {
    throw new Error('The replacement run id must be a guarded decimal string.');
  }
  if (!Number.isSafeInteger(Number(value))) {
    throw new Error('The replacement run id is out of range.');
  }
  // The canonical value stays the guarded string. The trusted payload, the API
  // route and the tag all carry the same characters, so an already validated
  // value is never re-parsed into a different type at a later boundary.
  return value;
}

export function assertReplacementAttempt(value) {
  if (typeof value !== 'string' || !DECIMAL_PATTERN.test(value)) {
    throw new Error(
      'The replacement attempt must be a guarded decimal string.',
    );
  }
  if (!Number.isSafeInteger(Number(value))) {
    throw new Error('The replacement attempt is out of range.');
  }
  return value;
}

// The approved prior tag is bound to the approved prior run id and attempt, so a
// tag that merely looks like a qualification tag is refused.
export function assertReplacementTag(value, runId, attempt) {
  assertCandidateTag(value);
  const expected = `qualify-${runId}-${attempt}`;
  if (value !== expected) {
    throw new Error(
      'The replacement tag does not equal the approved prior run tag.',
    );
  }
  return value;
}

export function assertReplacementDigest(value) {
  return requireDigest(value, 'The replacement digest');
}

export function assertReplacementCommit(value) {
  return requireHexSha(value, 'The replacement commit');
}

// The five replacement values are all-or-nothing. Supplying some of them, or
// supplying them alongside a non-replacement dispatch mode, is a mixed mode and
// fails closed instead of silently falling back to the normal rule set.
export function replacementFromInputs(inputs, { required = false } = {}) {
  if (inputs === null || typeof inputs !== 'object') {
    throw new Error(
      'The dispatch payload carries no inputs to authorise a replacement.',
    );
  }
  const present = REPLACEMENT_KEYS.filter(
    (key) => typeof inputs[key] === 'string' && inputs[key] !== '',
  );
  if (present.length === 0) {
    if (required) {
      throw new Error(
        'The replacement dispatch carries no approved prior run identity.',
      );
    }
    return null;
  }
  if (present.length !== REPLACEMENT_KEYS.length) {
    throw new Error(
      'The replacement dispatch is incomplete: the prior run id, attempt, tag, digest and commit must all be supplied.',
    );
  }
  const runId = assertReplacementRunId(inputs.replacement_run);
  const attempt = assertReplacementAttempt(inputs.replacement_attempt);
  const tag = assertReplacementTag(inputs.replacement_tag, runId, attempt);
  const digest = assertReplacementDigest(inputs.replacement_digest);
  const commit = assertReplacementCommit(inputs.replacement_commit);
  return { runId, attempt, tag, digest, commit };
}

// The prior run is identified through the trusted API, never from a supplied
// summary: the canonical workflow, the manual dispatch event, the protected
// branch, the terminal attempt, the failed conclusion and the approved commit
// must all agree, or the admission fails closed.
export function assertPriorRun({ run, runId, attempt, commit }) {
  const id = assertReplacementRunId(runId);
  const expectedAttempt = assertReplacementAttempt(attempt);
  const expectedCommit = assertReplacementCommit(commit);
  if (run === null || typeof run !== 'object') {
    throw new Error('The prior qualification run did not resolve.');
  }
  // The API reports the run id as a JSON number; it is normalised to the same
  // canonical string at this single comparison boundary, so a numeric or a
  // string form of the same id can never compare equal by accident.
  if (typeof run.id !== 'number' || String(run.id) !== id) {
    throw new Error(
      'The prior run id does not equal the approved replacement run id.',
    );
  }
  if (run.path !== CANONICAL_WORKFLOW_PATH) {
    throw new Error(
      'The prior run is not the canonical qualification workflow.',
    );
  }
  if (run.event !== CANONICAL_EVENT) {
    throw new Error('The prior run was not a manual dispatch.');
  }
  if (run.head_branch !== 'main') {
    throw new Error('The prior run was not on the protected main branch.');
  }
  if (run.head_sha !== expectedCommit) {
    throw new Error(
      'The prior run commit does not equal the approved prior commit.',
    );
  }
  if (
    typeof run.run_attempt !== 'number' ||
    String(run.run_attempt) !== expectedAttempt
  ) {
    throw new Error(
      'The prior terminal attempt does not equal the approved attempt.',
    );
  }
  if (run.status !== 'completed') {
    throw new Error('The prior run is not completed.');
  }
  if (run.conclusion !== 'failure') {
    throw new Error('The prior run did not end in failure.');
  }
  const repository =
    run.head_repository?.full_name ?? run.repository?.full_name;
  if (repository !== CANONICAL_REPOSITORY) {
    throw new Error('The prior run is not bound to the canonical repository.');
  }
  return { id, attempt: expectedAttempt, commit: expectedCommit };
}

// The approved prior commit must be an ancestor of the protected run commit, so
// the prior run was built from protected main history rather than a side branch.
export function assertPriorAncestry({ status }) {
  if (status !== 'ahead' && status !== 'identical') {
    throw new Error(
      'The approved prior commit is not an ancestor of the protected run commit.',
    );
  }
  return true;
}

// The prior attempt must be the one the recovery record describes: the read-only
// preflight and the build, smoke and push succeeded, the signing job failed at
// the pre-sign SBOM step before Cosign, and both attestation steps and the
// read-only verifier were skipped. A prior run that already signed, or that
// failed earlier, is not the approved prior candidate.
export function assertPriorAttemptJobs({ jobs }) {
  if (!Array.isArray(jobs)) {
    throw new Error('The prior run job listing is not an array.');
  }
  const expected = Object.values(PRIOR_JOB_NAMES);
  if (jobs.length !== expected.length) {
    throw new Error(
      `The prior run carries ${jobs.length} jobs instead of the four qualification jobs.`,
    );
  }
  const named = (name) => jobs.filter((job) => job?.name === name);
  for (const name of expected) {
    if (named(name).length !== 1) {
      throw new Error(
        `The prior run does not carry exactly one job named ${name}.`,
      );
    }
  }
  if (named(PRIOR_JOB_NAMES.preflight)[0]?.conclusion !== 'success') {
    throw new Error('The prior read-only preflight job did not succeed.');
  }
  if (named(PRIOR_JOB_NAMES.qualify)[0]?.conclusion !== 'success') {
    // The approved prior artifact exists only because this job pushed it.
    throw new Error(
      'The prior build, smoke and publish job did not succeed, so the approved prior artifact was not produced.',
    );
  }
  const sign = named(PRIOR_JOB_NAMES.sign)[0];
  if (sign?.conclusion !== 'failure') {
    throw new Error(
      'The prior signing job did not fail, so the approved prior candidate may already be signed.',
    );
  }
  const failed = (sign?.steps ?? []).filter(
    (step) => step?.conclusion === 'failure',
  );
  if (failed.length !== 1) {
    throw new Error(
      'The prior signing job does not carry exactly one failed step.',
    );
  }
  if (!PRIOR_SIGN_STEP_NAMES.has(failed[0]?.name)) {
    throw new Error(
      'The prior signing job did not fail at the pre-sign SBOM step.',
    );
  }
  for (const step of sign?.steps ?? []) {
    if (
      PRIOR_ATTEST_STEP_NAMES.has(step?.name) &&
      step?.conclusion !== 'skipped'
    ) {
      throw new Error('The prior attestation steps were not skipped.');
    }
  }
  if (named(PRIOR_JOB_NAMES.verify)[0]?.conclusion !== 'skipped') {
    throw new Error('The prior read-only verification job was not skipped.');
  }
  return true;
}

// Every tag on the destination is classified. A malformed qualification-like
// tag, an unexpected product tag, a second qualification tag on one version, a
// missing seed and an untagged version all fail closed.
function classifyDestinationTags(version, { phase } = {}) {
  const tags = version?.metadata?.container?.tags;
  if (!Array.isArray(tags)) {
    throw new Error('A destination version has no tag listing.');
  }
  const postSign = phase === 'verify';
  if (tags.length === 0) {
    // An untagged manifest is what an OCI 1.1 referrer record looks like, so it
    // is only admitted after signing; before signing it is an anomaly.
    if (postSign) {
      return { qualification: [], referrers: [], seed: false, sidecar: true };
    }
    throw new Error('A destination version carries no tag.');
  }
  const qualification = [];
  const referrers = [];
  let seed = false;
  let sidecar = true;
  for (const tag of tags) {
    if (typeof tag !== 'string' || tag === '') {
      throw new Error('A destination version carries a malformed tag.');
    }
    if (TAG_PATTERN.test(tag)) {
      qualification.push(tag);
      sidecar = false;
      continue;
    }
    if (tag.startsWith('qualify')) {
      throw new Error('The destination carries a malformed qualification tag.');
    }
    if (tag === SEED_TAG) {
      seed = true;
      sidecar = false;
      continue;
    }
    if (REFERRER_TAG_PATTERN.test(tag)) {
      referrers.push(tag);
      continue;
    }
    if (postSign && SIDECAR_TAG_PATTERN.test(tag)) {
      continue;
    }
    throw new Error(
      'The destination carries an unexpected tag outside the qualification namespace.',
    );
  }
  return { qualification, referrers, seed, sidecar };
}

// The replacement inventory. `phase: 'before'` proves the destination still
// carries exactly the approved prior version and nothing else, so it runs before
// the build and again immediately before the push. `phase: 'after'` proves
// exactly the approved prior version plus this run version at the announced
// digest, so it runs after the push and before signing. `phase: 'verify'` makes
// the same product-tag assertions in the read-only verifier, where a successful
// `cosign sign` has already added OCI 1.1 referrer records: an untagged bundle
// manifest or a fallback index tagged exactly `sha256-<digest>`. Those sidecars
// carry no product tag and are bound by the exact keyless signature verification
// and the audited pre-sign inventory, so only there are they tolerated; a tag
// outside the sidecar grammar is still refused. The approved prior artifact is
// never overwritten or deleted.
export function assertReplacementInventory({
  versions,
  priorTag,
  priorDigest,
  currentTag,
  digest = null,
  phase,
}) {
  assertCandidateTag(priorTag);
  assertCandidateTag(currentTag);
  requireDigest(priorDigest, 'the approved prior digest');
  if (priorTag === currentTag) {
    throw new Error('The replacement tag equals the current run tag.');
  }
  if (phase !== 'before' && phase !== 'after' && phase !== 'verify') {
    throw new Error(`Unknown replacement inventory phase: ${String(phase)}.`);
  }
  if (!Array.isArray(versions)) {
    throw new Error('The destination version listing is not an array.');
  }
  const classified = versions.map((version) => ({
    version,
    ...classifyDestinationTags(version, { phase }),
  }));
  const seedVersions = classified.filter((entry) => entry.seed);
  if (seedVersions.length !== 1) {
    throw new Error(
      `Exactly one destination version carries the seed tag, found ${seedVersions.length}.`,
    );
  }
  if (seedVersions[0].qualification.length > 0) {
    throw new Error('The seed version carries a qualification tag.');
  }
  const priorVersions = classified.filter((entry) =>
    entry.qualification.includes(priorTag),
  );
  if (priorVersions.length !== 1) {
    throw new Error(
      'The destination does not carry exactly one version with the approved prior tag.',
    );
  }
  const prior = priorVersions[0];
  if (prior.qualification.length !== 1) {
    throw new Error(
      'A second qualification tag is attached to the approved prior version.',
    );
  }
  const priorActual = requireDigest(
    prior.version?.name,
    'the approved prior version digest',
  );
  if (priorActual !== priorDigest) {
    throw new Error(
      'The approved prior version digest does not equal the approved prior digest.',
    );
  }
  const qualificationTags = classified.flatMap((entry) => entry.qualification);
  if (phase === 'before') {
    if (qualificationTags.length !== 1) {
      throw new Error(
        `The destination carries ${qualificationTags.length} qualification tags before the replacement; exactly the approved prior tag is allowed.`,
      );
    }
    if (qualificationTags.includes(currentTag)) {
      throw new Error(
        'The destination already carries a tag for the current run.',
      );
    }
  } else {
    requireDigest(digest, 'the replacement candidate digest');
    if (qualificationTags.length !== 2) {
      throw new Error(
        `The destination carries ${qualificationTags.length} qualification tags after the replacement; exactly the approved prior tag and this run tag are allowed.`,
      );
    }
    if (
      !qualificationTags.includes(priorTag) ||
      !qualificationTags.includes(currentTag)
    ) {
      throw new Error(
        'The destination qualification tags are not exactly the approved prior tag and this run tag.',
      );
    }
    const currentVersions = classified.filter((entry) =>
      entry.qualification.includes(currentTag),
    );
    if (currentVersions.length !== 1) {
      throw new Error(
        'The destination does not carry exactly one version for the current run.',
      );
    }
    if (currentVersions[0].qualification.length !== 1) {
      throw new Error(
        'A second qualification tag is attached to this run version.',
      );
    }
    const currentActual = requireDigest(
      currentVersions[0].version?.name,
      'this run version digest',
    );
    if (currentActual !== digest) {
      throw new Error(
        'This run version digest does not equal the announced candidate digest.',
      );
    }
  }
  // Every remaining version must be the seed, a qualification version or a
  // signature referrer; anything else is an extra product. Only the post-sign
  // read-only phase also admits a sidecar record, and only because the product
  // tags above are still bound to their exact digests.
  for (const entry of classified) {
    const tolerated =
      entry.seed ||
      entry.qualification.length > 0 ||
      entry.referrers.length > 0 ||
      (phase === 'verify' && entry.sidecar);
    if (tolerated) {
      continue;
    }
    throw new Error(
      'The destination carries an unexpected version outside the approved set.',
    );
  }
  return {
    phase,
    qualificationTags: qualificationTags.length,
    seedVersions: seedVersions.length,
    priorVersions: priorVersions.length,
  };
}

// The concurrency group serialises the destination, so any other qualification
// run that is still queued or running is an active publication and must stop
// this run instead of racing it.
export function assertNoConcurrentPublication({ runs, runId }) {
  if (!Array.isArray(runs)) {
    throw new Error('The workflow run listing is not an array.');
  }
  if (typeof runId !== 'string' || !DECIMAL_PATTERN.test(runId)) {
    throw new Error('The current run id is not a guarded decimal string.');
  }
  const id = Number(runId);
  const active = runs.filter(
    (run) =>
      run?.path === CANONICAL_WORKFLOW_PATH &&
      run?.id !== id &&
      ACTIVE_RUN_STATUSES.has(run?.status),
  );
  if (active.length > 0) {
    throw new Error(
      `Another qualification run is active (${active.length}); a concurrent publication is not allowed.`,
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

// The prior run identity is read from the trusted API by its own id, so a
// substituted or renamed run cannot be admitted.
function priorRun(runId) {
  return ghJson([
    'api',
    '--method',
    'GET',
    `repos/${CANONICAL_REPOSITORY}/actions/runs/${assertReplacementRunId(runId)}`,
  ]);
}

// The approved prior commit must be reachable from the protected run commit.
function compareCommits(base, head) {
  const comparison = ghJson([
    'api',
    '--method',
    'GET',
    `repos/${CANONICAL_REPOSITORY}/compare/${requireHexSha(base, 'the approved prior commit')}...${requireHexSha(head, 'the run commit')}`,
  ]);
  return comparison?.status;
}

// The workflow-specific run listing is used only to prove that no other
// qualification publication is active. Reading the whole repository's runs
// instead would be truncated by unrelated workflows, so the endpoint is scoped
// to the canonical workflow and paginated. It is read-only.
function workflowRuns() {
  const workflow = CANONICAL_WORKFLOW_PATH.split('/').pop();
  const runs = [];
  for (let page = 1; page <= 5; page += 1) {
    const batch = ghJson([
      'api',
      '--method',
      'GET',
      `repos/${CANONICAL_REPOSITORY}/actions/workflows/${workflow}/runs?per_page=100&page=${page}`,
    ]).workflow_runs;
    if (!Array.isArray(batch)) {
      throw new Error('The workflow run listing is not an array.');
    }
    runs.push(...batch);
    if (batch.length < 100) {
      return runs;
    }
  }
  throw new Error('The workflow run listing did not terminate within 5 pages.');
}

// The prior run's jobs are read for the exact terminal attempt, so the recovery
// is bound to the attempt that actually failed rather than to a generic failed
// run or to a later attempt of the same run.
function priorRunJobs(runId, attempt) {
  return ghJson([
    'api',
    '--method',
    'GET',
    `repos/${CANONICAL_REPOSITORY}/actions/runs/${assertReplacementRunId(runId)}/attempts/${assertReplacementAttempt(attempt)}/jobs?per_page=100`,
  ]).jobs;
}

// The current run tag is derived from the trusted run identity, never supplied.
function currentRunTag() {
  return assertCandidateTag(
    `qualify-${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT}`,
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

// The dispatch input mode must authorise the guard mode. `require` is the
// writing path and is authorised by the `qualify` and `replacement` dispatch
// modes only: `replacement-preflight` is deliberately read-only and can never
// reach a write. The read-only `preflight` check accepts any valid dispatch
// mode, because the preflight job also runs inside an authorised writing run
// and must not fail before the candidate job. Any other guard mode is refused,
// so a typo can never widen the authority of a dispatch.
const DESTINATION_DISPATCH_MODES = new Set([
  'preflight',
  'replacement-preflight',
  'qualify',
  'replacement',
]);

// Only these dispatch modes may authorise a write. `replacement-preflight` is
// deliberately excluded: the read-only admission can never reach a write.
const WRITING_DISPATCH_MODES = new Set(['qualify', 'replacement']);

function dispatchInputs() {
  return assertTrustedDispatchEvent(readEventPayload());
}

// The run commit is the trusted dispatch's own `expected_sha`, which
// `assertTrustedDispatchEvent` has already bound to `GITHUB_SHA`. Reading it in
// one place keeps an unvalidated or missing commit out of the ancestry
// comparison.
function trustedRunCommit() {
  return dispatchInputs().expected_sha;
}

function approvalFromInputs(inputs) {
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

export function approvalFromEvent(mode) {
  if (mode !== 'require' && mode !== 'preflight') {
    throw new Error(`Unknown destination mode: ${String(mode)}.`);
  }
  const inputs = dispatchInputs();
  if (!DESTINATION_DISPATCH_MODES.has(inputs.mode)) {
    throw new Error('The dispatch mode is not a known destination mode.');
  }
  if (mode === 'require' && !WRITING_DISPATCH_MODES.has(inputs.mode)) {
    throw new Error(
      'The dispatch mode does not authorise the writing destination check.',
    );
  }
  return approvalFromInputs(inputs);
}

// The writing authority: the dispatch mode, the replacement identity when the
// replacement mode was dispatched, and the destination approval pair, all read
// from the trusted event payload. A mixed mode (replacement values on a qualify
// dispatch, or a replacement dispatch without them) and an unknown mode fail
// closed here, before any destination is read.
const isMissing = (value) => value === null || value === undefined;

// The complete replacement identity, shared by the read-only admission and the
// writing replacement mode: the five approved prior-run values and the
// destination approval pair must all be present.
function replacementIdentity(inputs) {
  const replacement = replacementFromInputs(inputs);
  if (replacement === null) {
    throw new Error(
      'The replacement dispatch carries no approved prior run identity.',
    );
  }
  const approval = approvalFromInputs(inputs);
  if (
    isMissing(approval.expectedPackageId) ||
    isMissing(approval.expectedSeedDigest)
  ) {
    throw new Error(
      'The replacement dispatch needs the expected destination package id and the seed digest.',
    );
  }
  return { replacement, ...approval };
}

// The read-only replacement authority. It accepts the dedicated
// `replacement-preflight` dispatch mode, which is not a writing mode, so the
// live failed artifact can be admitted while the package role is still Read.
export function replacementAuthority() {
  const inputs = dispatchInputs();
  if (
    inputs.mode !== 'replacement' &&
    inputs.mode !== 'replacement-preflight'
  ) {
    throw new Error('The dispatch mode is not a replacement dispatch mode.');
  }
  return { dispatchMode: inputs.mode, ...replacementIdentity(inputs) };
}

export function writingAuthority() {
  const inputs = dispatchInputs();
  if (inputs.mode === 'qualify') {
    if (replacementFromInputs(inputs) !== null) {
      throw new Error(
        'The qualify dispatch also carries replacement inputs; mixed modes are refused.',
      );
    }
    const approval = approvalFromInputs(inputs);
    if (
      isMissing(approval.expectedPackageId) ||
      isMissing(approval.expectedSeedDigest)
    ) {
      throw new Error(
        'The qualify dispatch needs the expected destination package id and the seed digest.',
      );
    }
    return { dispatchMode: 'qualify', replacement: null, ...approval };
  }
  if (inputs.mode === 'replacement') {
    return { dispatchMode: 'replacement', ...replacementIdentity(inputs) };
  }
  throw new Error(
    'The dispatch mode does not authorise the writing destination check.',
  );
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

// Read-only proof of the destination: a known-good public package must resolve
// (auth and transport control), the dedicated private destination must resolve
// as a private container package with a stable numeric id, and the inert seed
// must resolve to exactly one version digest. The seed is never pulled or
// executed: its digest is the registry's own version digest for the tag.
async function proveDestination({
  requireApproved,
  expectedPackageId = null,
  expectedSeedDigest = null,
}) {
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
    requireApproved,
    expectedPackageId,
    expectedSeedDigest,
  });
  return { versions, seedDigest, destination };
}

// The positive public transport control and the explicit anonymous denial of the
// exact subject digest. Both must hold or the private boundary is not proven.
async function proveAnonymousBoundary(subjectDigest) {
  const baseline = await anonymousManifest(
    `${CANONICAL_OWNER}/${CONTROL_PACKAGE}`,
    FOREIGN_DIGEST,
  );
  assertAnonymousTransport(baseline);
  const denied = await anonymousManifest(
    `${CANONICAL_OWNER}/${CANONICAL_PACKAGE}`,
    subjectDigest,
  );
  assertAnonymousDenied(denied);
}

// The replacement admission. The exact failed run, its terminal attempt, its
// protected main commit, its exact tag and its approved digest are proven from
// the trusted API and the authenticated version listing, then the destination is
// required to carry exactly the approved prior version and nothing else. The
// approved prior artifact is never overwritten or deleted.
async function proveReplacementPrior({ replacement, versions, runCommit }) {
  requireHexSha(runCommit, 'the run commit');
  const run = priorRun(replacement.runId);
  assertPriorRun({
    run,
    runId: replacement.runId,
    attempt: replacement.attempt,
    commit: replacement.commit,
  });
  assertPriorAncestry({
    status: compareCommits(replacement.commit, runCommit),
  });
  assertPriorAttemptJobs({
    jobs: priorRunJobs(replacement.runId, replacement.attempt),
  });
  assertReplacementInventory({
    versions,
    priorTag: replacement.tag,
    priorDigest: replacement.digest,
    currentTag: currentRunTag(),
    phase: 'before',
  });
  assertNoConcurrentPublication({
    runs: workflowRuns(),
    runId: process.env.GITHUB_RUN_ID,
  });
  console.log(
    'PASS the approved prior run identity, source and terminal attempt',
  );
  console.log(
    'PASS the approved prior attempt failed at the pre-sign SBOM step and produced the approved artifact',
  );
  console.log(
    'PASS the approved prior version is present at its approved digest',
  );
  console.log(
    'PASS the destination carries no replacement or current-run publication yet',
  );
  console.log('PASS no other qualification publication is active');
}

// Read-only proof of the one approved destination, reused before the build,
// before the push, before signing and by the hosted verification. This is the
// destination invariant only: it holds before and after the upload alike, so
// the sign and verify jobs can re-prove it without re-running a publication
// inventory that the new upload has already changed. `preflight` may run
// without the approval and then only proves the destination predicates;
// `require` is the writing path and fails closed when the dispatch is not a
// writing dispatch. Publication phasing lives in `publication-precheck` and
// `candidate-version`, and the prior-run admission lives in
// `replacement-admission`. Nothing private is printed: only the predicate names
// and their booleans, so the log is safe on a public repository and the exact
// id and digest stay in the trusted event payload.
async function destinationGuard({
  mode,
  expectedPackageId = null,
  expectedSeedDigest = null,
}) {
  destinationMode(mode);
  const { seedDigest, destination } = await proveDestination({
    requireApproved: mode === 'require',
    expectedPackageId,
    expectedSeedDigest,
  });
  await proveAnonymousBoundary(seedDigest);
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

// The read-only replacement admission: the exact failed run, its terminal
// attempt, its protected main commit, the jobs that actually ran, its exact tag
// and its approved digest, the still-unchanged destination and the absence of
// any concurrent publication. It runs with no write permission, no OIDC and no
// build, and it accepts both the dedicated `replacement-preflight` dispatch
// mode (which can never reach a write) and the writing `replacement` mode, where
// it is the admission gate the candidate job depends on.
async function replacementAdmissionGuard() {
  const authority = replacementAuthority();
  const { versions, seedDigest } = await proveDestination({
    requireApproved: true,
    expectedPackageId: authority.expectedPackageId,
    expectedSeedDigest: authority.expectedSeedDigest,
  });
  await proveReplacementPrior({
    replacement: authority.replacement,
    versions,
    runCommit: trustedRunCommit(),
  });
  await proveAnonymousBoundary(seedDigest);
  console.log(
    'PASS the replacement admission is read-only and the destination is unchanged',
  );
}

// The one-publication precheck, mode-aware. qualify: no qualification tag may
// exist yet. replacement: exactly the approved prior version may exist, and no
// tag for the current run.
async function publicationPrecheckGuard() {
  const authority = resolveDispatchAuthority();
  const versions = destinationVersions();
  if (authority.replacement !== null) {
    assertReplacementInventory({
      versions,
      priorTag: authority.replacement.tag,
      priorDigest: authority.replacement.digest,
      currentTag: currentRunTag(),
      phase: 'before',
    });
    console.log(
      'PASS the destination carries exactly the approved prior version and no replacement publication',
    );
    return;
  }
  assertNoQualificationTag({ versions });
  console.log('PASS no destination version carries a qualification tag yet');
}

// The post-push check, mode-aware. qualify: exactly one qualification version at
// this run tag and digest. replacement: exactly the approved prior version plus
// this run version, each at its own digest. `--phase verify` is the post-sign
// read-only phase, where a successful signature has already added OCI 1.1
// referrer records; the product-tag assertions are identical there and only the
// sidecar tolerance differs. The default `after` phase is the strict one.
async function candidateVersionGuard(tag, digest, phase = 'after') {
  assertCandidateTag(tag);
  requireDigest(digest, 'candidate digest');
  if (phase !== 'after' && phase !== 'verify') {
    throw new Error(`Unknown candidate version phase: ${String(phase)}.`);
  }
  const authority = resolveDispatchAuthority();
  const versions = destinationVersions();
  if (authority.replacement !== null) {
    assertReplacementInventory({
      versions,
      priorTag: authority.replacement.tag,
      priorDigest: authority.replacement.digest,
      currentTag: tag,
      digest,
      phase,
    });
    console.log(
      'PASS exactly the approved prior version and this run version are present at their digests',
    );
    return;
  }
  assertCandidateVersion({ versions, tag, digest });
  console.log(
    'PASS exactly the expected run tag resolves to the candidate digest',
  );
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
  await proveAnonymousBoundary(digest);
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

  // The replacement fixtures. The prior run identity is synthetic and the tag is
  // bound to the run id and attempt, so a renamed, ambiguous or malformed tag is
  // refused instead of being admitted as a publication.
  const priorRunId = '52001000001';
  const priorAttempt = '1';
  const priorTag = `qualify-${priorRunId}-${priorAttempt}`;
  const priorCommit = other;
  const priorDigest = `sha256:${'d'.repeat(64)}`;
  const currentTag = 'qualify-52002000001-1';
  const currentDigest = `sha256:${'e'.repeat(64)}`;
  const replacementSeedVersion = {
    name: digest,
    metadata: { container: { tags: [SEED_TAG] } },
  };
  const priorVersion = {
    name: priorDigest,
    metadata: { container: { tags: [priorTag] } },
  };
  const currentVersion = {
    name: currentDigest,
    metadata: { container: { tags: [currentTag] } },
  };
  const replacementReferrerVersion = {
    name: `sha256:${'f'.repeat(64)}`,
    metadata: { container: { tags: [`sha256-${'0'.repeat(64)}.sig`] } },
  };
  const replacementInputs = {
    replacement_run: priorRunId,
    replacement_attempt: priorAttempt,
    replacement_tag: priorTag,
    replacement_digest: priorDigest,
    replacement_commit: priorCommit,
  };
  const priorRunRecord = {
    id: Number(priorRunId),
    path: CANONICAL_WORKFLOW_PATH,
    event: CANONICAL_EVENT,
    head_branch: 'main',
    head_sha: priorCommit,
    run_attempt: Number(priorAttempt),
    status: 'completed',
    conclusion: 'failure',
    repository: { full_name: CANONICAL_REPOSITORY },
  };
  // The jobs the prior attempt actually ran, as the immutable evidence of the
  // failed revision: build, smoke and push green, the signing job failed at the
  // pre-sign SBOM step, both attestation steps and the verifier skipped.
  const priorRunJobsRecord = [
    { name: PRIOR_JOB_NAMES.preflight, conclusion: 'success', steps: [] },
    {
      name: PRIOR_JOB_NAMES.qualify,
      conclusion: 'success',
      steps: [
        {
          name: 'Publish the candidate and verify the private boundary',
          conclusion: 'success',
        },
      ],
    },
    {
      name: PRIOR_JOB_NAMES.sign,
      conclusion: 'failure',
      steps: [
        {
          name: 'Guard the candidate digest and image reference',
          conclusion: 'success',
        },
        { name: 'Install pinned Syft and Cosign', conclusion: 'success' },
        {
          name: 'Pull, describe, sign and attest the candidate',
          conclusion: 'failure',
        },
        { name: 'Attest the SLSA build provenance', conclusion: 'skipped' },
        {
          name: 'Attest the image-derived SPDX document',
          conclusion: 'skipped',
        },
      ],
    },
    { name: PRIOR_JOB_NAMES.verify, conclusion: 'skipped', steps: [] },
  ];

  assert.deepEqual(
    withEnv(publishEvent(trustedEvent()), () => approvalFromEvent('require')),
    { expectedPackageId: 4242, expectedSeedDigest: digest },
  );
  // The actual dispatch matrix: the read-only `preflight` check must accept
  // every valid dispatch mode, because the read-only preflight job also runs
  // inside an authorised `qualify` or `replacement` run and must not fail
  // before the candidate job. Only `require` is restricted to a writing
  // dispatch.
  const approvalMatrix = [
    ['preflight dispatch, preflight check', 'preflight', 'preflight', true],
    ['qualify dispatch, preflight check', 'qualify', 'preflight', true],
    ['replacement dispatch, preflight check', 'replacement', 'preflight', true],
    [
      'replacement-preflight dispatch, preflight check',
      'replacement-preflight',
      'preflight',
      true,
    ],
    ['preflight dispatch, require check', 'preflight', 'require', false],
    ['qualify dispatch, require check', 'qualify', 'require', true],
    ['replacement dispatch, require check', 'replacement', 'require', true],
    [
      'replacement-preflight dispatch, require check',
      'replacement-preflight',
      'require',
      false,
    ],
  ];
  for (const [label, dispatchMode, guardMode, allowed] of approvalMatrix) {
    const inputs = { ...trustedEvent().inputs, mode: dispatchMode };
    if (
      dispatchMode === 'replacement' ||
      dispatchMode === 'replacement-preflight'
    ) {
      Object.assign(inputs, replacementInputs);
    }
    const payload = trustedEvent({ inputs });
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
        /does not authorise the writing destination check/,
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
  // --- Replacement admission ------------------------------------------------

  assert.deepEqual(
    assertPriorRun({
      run: priorRunRecord,
      runId: priorRunId,
      attempt: priorAttempt,
      commit: priorCommit,
    }),
    {
      id: priorRunId,
      attempt: priorAttempt,
      commit: priorCommit,
    },
  );
  // The canonical identity stays the guarded string: a JSON number from the API
  // is normalised at the comparison boundary, while a number supplied as the
  // approval is refused rather than silently accepted.
  expectReject(
    'numeric prior run id',
    () =>
      assertPriorRun({
        run: priorRunRecord,
        runId: Number(priorRunId),
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /must be a guarded decimal string/,
  );
  expectReject(
    'non-numeric API run attempt',
    () =>
      assertPriorRun({
        run: { ...priorRunRecord, run_attempt: priorAttempt },
        runId: priorRunId,
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /does not equal the approved attempt/,
  );
  expectReject(
    'non-numeric API run id',
    () =>
      assertPriorRun({
        run: { ...priorRunRecord, id: String(priorRunId) },
        runId: priorRunId,
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /does not equal the approved replacement run id/,
  );
  expectReject(
    'wrong prior run id',
    () =>
      assertPriorRun({
        run: priorRunRecord,
        runId: '52001000002',
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /does not equal the approved replacement run id/,
  );
  expectReject(
    'wrong prior workflow',
    () =>
      assertPriorRun({
        run: { ...priorRunRecord, path: CI_WORKFLOW_PATH },
        runId: priorRunId,
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /not the canonical qualification workflow/,
  );
  expectReject(
    'wrong prior event',
    () =>
      assertPriorRun({
        run: { ...priorRunRecord, event: 'push' },
        runId: priorRunId,
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /not a manual dispatch/,
  );
  expectReject(
    'wrong prior branch',
    () =>
      assertPriorRun({
        run: { ...priorRunRecord, head_branch: 'release' },
        runId: priorRunId,
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /not on the protected main branch/,
  );
  expectReject(
    'wrong prior commit',
    () =>
      assertPriorRun({
        run: priorRunRecord,
        runId: priorRunId,
        attempt: priorAttempt,
        commit: sha,
      }),
    /does not equal the approved prior commit/,
  );
  expectReject(
    'wrong prior attempt',
    () =>
      assertPriorRun({
        run: priorRunRecord,
        runId: priorRunId,
        attempt: '2',
        commit: priorCommit,
      }),
    /does not equal the approved attempt/,
  );
  expectReject(
    'prior run not completed',
    () =>
      assertPriorRun({
        run: { ...priorRunRecord, status: 'in_progress' },
        runId: priorRunId,
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /is not completed/,
  );
  expectReject(
    'prior run succeeded',
    () =>
      assertPriorRun({
        run: { ...priorRunRecord, conclusion: 'success' },
        runId: priorRunId,
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /did not end in failure/,
  );
  expectReject(
    'prior run from a foreign repository',
    () =>
      assertPriorRun({
        run: { ...priorRunRecord, repository: { full_name: 'evil/ArkeBraid' } },
        runId: priorRunId,
        attempt: priorAttempt,
        commit: priorCommit,
      }),
    /not bound to the canonical repository/,
  );
  assertPriorAncestry({ status: 'ahead' });
  assertPriorAncestry({ status: 'identical' });
  expectReject(
    'prior commit diverged',
    () => assertPriorAncestry({ status: 'diverged' }),
    /not an ancestor/,
  );
  expectReject(
    'prior commit behind',
    () => assertPriorAncestry({ status: 'behind' }),
    /not an ancestor/,
  );
  // The canonical replacement identity stays a guarded string through every
  // boundary, and a number is refused instead of being coerced.
  assert.equal(assertReplacementRunId(priorRunId), priorRunId);
  assert.equal(assertReplacementAttempt(priorAttempt), priorAttempt);
  for (const rejected of [
    Number(priorRunId),
    '0',
    '042',
    '-1',
    ' 42',
    '4.2',
    'abc',
    '',
  ]) {
    expectReject(
      `replacement run id ${JSON.stringify(rejected)}`,
      () => assertReplacementRunId(rejected),
      /guarded decimal string/,
    );
  }
  expectReject(
    'replacement run id out of range',
    () => assertReplacementRunId('9'.repeat(19)),
    /run id is out of range/,
  );
  expectReject(
    'replacement attempt out of range',
    () => assertReplacementAttempt('9'.repeat(19)),
    /attempt is out of range/,
  );
  assertReplacementTag(priorTag, priorRunId, priorAttempt);
  expectReject(
    'renamed prior tag',
    () =>
      assertReplacementTag('qualify-52001000002-1', priorRunId, priorAttempt),
    /does not equal the approved prior run tag/,
  );
  assert.deepEqual(replacementFromInputs(replacementInputs), {
    runId: priorRunId,
    attempt: priorAttempt,
    tag: priorTag,
    digest: priorDigest,
    commit: priorCommit,
  });
  assert.equal(replacementFromInputs(trustedEvent().inputs), null);
  expectReject(
    'partial replacement inputs',
    () =>
      replacementFromInputs({
        ...replacementInputs,
        replacement_commit: undefined,
      }),
    /incomplete/,
  );
  expectReject(
    'missing replacement inputs',
    () => replacementFromInputs(trustedEvent().inputs, { required: true }),
    /no approved prior run identity/,
  );
  expectReject(
    'malformed replacement digest',
    () =>
      replacementFromInputs({
        ...replacementInputs,
        replacement_digest: 'sha256:abc',
      }),
    /lowercase sha256 digest/,
  );

  // Positive: before the replacement the destination carries exactly the seed,
  // the approved prior version and referrer records.
  assert.deepEqual(
    assertReplacementInventory({
      versions: [
        replacementSeedVersion,
        priorVersion,
        replacementReferrerVersion,
      ],
      priorTag,
      priorDigest,
      currentTag,
      phase: 'before',
    }),
    {
      phase: 'before',
      qualificationTags: 1,
      seedVersions: 1,
      priorVersions: 1,
    },
  );
  // Positive: after the push exactly the approved prior version plus this run
  // version remain, each at its own digest.
  assert.deepEqual(
    assertReplacementInventory({
      versions: [
        replacementSeedVersion,
        replacementReferrerVersion,
        currentVersion,
        priorVersion,
      ],
      priorTag,
      priorDigest,
      currentTag,
      digest: currentDigest,
      phase: 'after',
    }),
    { phase: 'after', qualificationTags: 2, seedVersions: 1, priorVersions: 1 },
  );
  expectReject(
    'extra qualification version before the replacement',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, priorVersion, { ...currentVersion }],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /exactly the approved prior tag is allowed/,
  );
  expectReject(
    'current-run tag already present',
    () =>
      assertReplacementInventory({
        versions: [
          replacementSeedVersion,
          {
            ...priorVersion,
            metadata: { container: { tags: [priorTag, currentTag] } },
          },
        ],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /second qualification tag is attached to the approved prior version/,
  );
  expectReject(
    'second qualification tag on the prior version',
    () =>
      assertReplacementInventory({
        versions: [
          replacementSeedVersion,
          {
            ...priorVersion,
            metadata: {
              container: { tags: [priorTag, 'qualify-52003000001-1'] },
            },
          },
        ],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /second qualification tag is attached to the approved prior version/,
  );
  expectReject(
    'malformed qualification-like tag',
    () =>
      assertReplacementInventory({
        versions: [
          replacementSeedVersion,
          priorVersion,
          {
            name: `sha256:${'1'.repeat(64)}`,
            metadata: { container: { tags: ['qualify-not-a-run'] } },
          },
        ],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /malformed qualification tag/,
  );
  expectReject(
    'unexpected product tag',
    () =>
      assertReplacementInventory({
        versions: [
          replacementSeedVersion,
          priorVersion,
          {
            name: `sha256:${'2'.repeat(64)}`,
            metadata: { container: { tags: ['v1.0.0'] } },
          },
        ],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /unexpected tag outside the qualification namespace/,
  );
  expectReject(
    'missing seed',
    () =>
      assertReplacementInventory({
        versions: [priorVersion],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /Exactly one destination version carries the seed tag/,
  );
  expectReject(
    'untagged version',
    () =>
      assertReplacementInventory({
        versions: [
          replacementSeedVersion,
          priorVersion,
          {
            name: `sha256:${'3'.repeat(64)}`,
            metadata: { container: { tags: [] } },
          },
        ],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /carries no tag/,
  );
  expectReject(
    'prior digest drift',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, priorVersion],
        priorTag,
        priorDigest: currentDigest,
        currentTag,
        phase: 'before',
      }),
    /does not equal the approved prior digest/,
  );
  expectReject(
    'missing prior version',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, replacementReferrerVersion],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /does not carry exactly one version with the approved prior tag/,
  );
  expectReject(
    'candidate digest drift after the push',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, priorVersion, currentVersion],
        priorTag,
        priorDigest,
        currentTag,
        digest: priorDigest,
        phase: 'after',
      }),
    /does not equal the announced candidate digest/,
  );
  expectReject(
    'replacement tag equals the current run tag',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, priorVersion],
        priorTag: currentTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /equals the current run tag/,
  );
  expectReject(
    'unknown inventory phase',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, priorVersion],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'during',
      }),
    /Unknown replacement inventory phase/,
  );

  // The prior attempt is bound to the jobs that actually ran, not to a generic
  // failed conclusion.
  assert.equal(assertPriorAttemptJobs({ jobs: priorRunJobsRecord }), true);
  // The SBOM/sign step was renamed by the registry-source fix, so the current
  // revision's step name is accepted for the same binding.
  assert.equal(
    assertPriorAttemptJobs({
      jobs: priorRunJobsRecord.map((job) =>
        job.name === PRIOR_JOB_NAMES.sign
          ? {
              ...job,
              steps: job.steps.map((step) =>
                step.name === 'Pull, describe, sign and attest the candidate'
                  ? {
                      ...step,
                      name: 'Describe the candidate, sign and attest it',
                    }
                  : step,
              ),
            }
          : job,
      ),
    }),
    true,
  );
  expectReject(
    'prior job listing not an array',
    () => assertPriorAttemptJobs({ jobs: {} }),
    /not an array/,
  );
  expectReject(
    'prior run missing a job',
    () => assertPriorAttemptJobs({ jobs: priorRunJobsRecord.slice(0, 3) }),
    /four qualification jobs/,
  );
  expectReject(
    'prior preflight did not succeed',
    () =>
      assertPriorAttemptJobs({
        jobs: priorRunJobsRecord.map((job) =>
          job.name === PRIOR_JOB_NAMES.preflight
            ? { ...job, conclusion: 'failure' }
            : job,
        ),
      }),
    /preflight job did not succeed/,
  );
  expectReject(
    'prior publish job did not succeed',
    () =>
      assertPriorAttemptJobs({
        jobs: priorRunJobsRecord.map((job) =>
          job.name === PRIOR_JOB_NAMES.qualify
            ? { ...job, conclusion: 'failure' }
            : job,
        ),
      }),
    /approved prior artifact was not produced/,
  );
  expectReject(
    'prior signing job succeeded',
    () =>
      assertPriorAttemptJobs({
        jobs: priorRunJobsRecord.map((job) =>
          job.name === PRIOR_JOB_NAMES.sign
            ? { ...job, conclusion: 'success' }
            : job,
        ),
      }),
    /may already be signed/,
  );
  expectReject(
    'prior signing job has two failed steps',
    () =>
      assertPriorAttemptJobs({
        jobs: priorRunJobsRecord.map((job) =>
          job.name === PRIOR_JOB_NAMES.sign
            ? {
                ...job,
                steps: [
                  ...job.steps,
                  { name: 'Extra failed step', conclusion: 'failure' },
                ],
              }
            : job,
        ),
      }),
    /exactly one failed step/,
  );
  expectReject(
    'prior signing job failed at the wrong step',
    () =>
      assertPriorAttemptJobs({
        jobs: priorRunJobsRecord.map((job) =>
          job.name === PRIOR_JOB_NAMES.sign
            ? {
                ...job,
                steps: job.steps.map((step) =>
                  step.conclusion === 'failure'
                    ? { ...step, name: 'Install pinned Syft and Cosign' }
                    : step,
                ),
              }
            : job,
        ),
      }),
    /did not fail at the pre-sign SBOM step/,
  );
  expectReject(
    'prior attestation step was not skipped',
    () =>
      assertPriorAttemptJobs({
        jobs: priorRunJobsRecord.map((job) =>
          job.name === PRIOR_JOB_NAMES.sign
            ? {
                ...job,
                steps: job.steps.map((step) =>
                  step.name === 'Attest the SLSA build provenance'
                    ? { ...step, conclusion: 'success' }
                    : step,
                ),
              }
            : job,
        ),
      }),
    /attestation steps were not skipped/,
  );
  expectReject(
    'prior verifier was not skipped',
    () =>
      assertPriorAttemptJobs({
        jobs: priorRunJobsRecord.map((job) =>
          job.name === PRIOR_JOB_NAMES.verify
            ? { ...job, conclusion: 'success' }
            : job,
        ),
      }),
    /verification job was not skipped/,
  );

  // Post-sign read-only verification tolerates the OCI 1.1 referrer records a
  // successful `cosign sign` adds: an untagged bundle manifest and a fallback
  // index tagged exactly `sha256-<digest>` with no suffix.
  const untaggedSidecar = {
    name: `sha256:${'4'.repeat(64)}`,
    metadata: { container: { tags: [] } },
  };
  const fallbackIndex = {
    name: `sha256:${'5'.repeat(64)}`,
    metadata: { container: { tags: [`sha256-${'5'.repeat(64)}`] } },
  };
  assert.deepEqual(
    assertReplacementInventory({
      versions: [
        replacementSeedVersion,
        priorVersion,
        currentVersion,
        untaggedSidecar,
        fallbackIndex,
        replacementReferrerVersion,
      ],
      priorTag,
      priorDigest,
      currentTag,
      digest: currentDigest,
      phase: 'verify',
    }),
    {
      phase: 'verify',
      qualificationTags: 2,
      seedVersions: 1,
      priorVersions: 1,
    },
  );
  // The same sidecars are still refused before the push and before signing.
  expectReject(
    'untagged sidecar before the push',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, priorVersion, untaggedSidecar],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /carries no tag/,
  );
  expectReject(
    'fallback index tag before the push',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, priorVersion, fallbackIndex],
        priorTag,
        priorDigest,
        currentTag,
        phase: 'before',
      }),
    /unexpected tag outside the qualification namespace/,
  );
  expectReject(
    'untagged sidecar before signing',
    () =>
      assertReplacementInventory({
        versions: [
          replacementSeedVersion,
          priorVersion,
          currentVersion,
          untaggedSidecar,
        ],
        priorTag,
        priorDigest,
        currentTag,
        digest: currentDigest,
        phase: 'after',
      }),
    /carries no tag/,
  );
  // A non-sidecar tag is still an extra product even after signing.
  expectReject(
    'product-like tag after signing',
    () =>
      assertReplacementInventory({
        versions: [
          replacementSeedVersion,
          priorVersion,
          currentVersion,
          {
            name: `sha256:${'6'.repeat(64)}`,
            metadata: { container: { tags: ['latest'] } },
          },
        ],
        priorTag,
        priorDigest,
        currentTag,
        digest: currentDigest,
        phase: 'verify',
      }),
    /unexpected tag outside the qualification namespace/,
  );
  // The product-tag assertions are unchanged after signing: a second
  // qualification tag and a drifted digest are still refused.
  expectReject(
    'extra qualification tag after signing',
    () =>
      assertReplacementInventory({
        versions: [
          replacementSeedVersion,
          priorVersion,
          currentVersion,
          {
            name: `sha256:${'7'.repeat(64)}`,
            metadata: { container: { tags: ['qualify-52004000001-1'] } },
          },
        ],
        priorTag,
        priorDigest,
        currentTag,
        digest: currentDigest,
        phase: 'verify',
      }),
    /exactly the approved prior tag and this run tag are allowed/,
  );
  expectReject(
    'candidate digest drift after signing',
    () =>
      assertReplacementInventory({
        versions: [replacementSeedVersion, priorVersion, currentVersion],
        priorTag,
        priorDigest,
        currentTag,
        digest: priorDigest,
        phase: 'verify',
      }),
    /does not equal the announced candidate digest/,
  );

  assertNoConcurrentPublication({
    runs: [
      { id: 1, path: CANONICAL_WORKFLOW_PATH, status: 'completed' },
      { id: 2, path: CI_WORKFLOW_PATH, status: 'in_progress' },
    ],
    runId: '3',
  });
  expectReject(
    'concurrent qualification run',
    () =>
      assertNoConcurrentPublication({
        runs: [{ id: 1, path: CANONICAL_WORKFLOW_PATH, status: 'in_progress' }],
        runId: '3',
      }),
    /concurrent publication is not allowed/,
  );
  expectReject(
    'queued qualification run',
    () =>
      assertNoConcurrentPublication({
        runs: [{ id: 1, path: CANONICAL_WORKFLOW_PATH, status: 'queued' }],
        runId: '3',
      }),
    /concurrent publication is not allowed/,
  );
  expectReject(
    'concurrency listing not an array',
    () => assertNoConcurrentPublication({ runs: {}, runId: '3' }),
    /not an array/,
  );

  // The writing authority is the single mode authority. A mixed mode, an
  // unknown mode and a missing approval pair all fail closed before any
  // destination is read.
  assert.deepEqual(
    withEnv(
      publishEvent(
        trustedEvent({
          inputs: {
            ...trustedEvent().inputs,
            mode: 'replacement',
            ...replacementInputs,
          },
        }),
      ),
      () => writingAuthority(),
    ),
    {
      dispatchMode: 'replacement',
      replacement: {
        runId: priorRunId,
        attempt: priorAttempt,
        tag: priorTag,
        digest: priorDigest,
        commit: priorCommit,
      },
      expectedPackageId: 4242,
      expectedSeedDigest: digest,
    },
  );
  assert.deepEqual(
    withEnv(publishEvent(trustedEvent()), () => writingAuthority()),
    {
      dispatchMode: 'qualify',
      replacement: null,
      expectedPackageId: 4242,
      expectedSeedDigest: digest,
    },
  );
  expectReject(
    'mixed mode: qualify dispatch with replacement inputs',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: { ...trustedEvent().inputs, ...replacementInputs },
          }),
        ),
        () => writingAuthority(),
      ),
    /mixed modes are refused/,
  );
  expectReject(
    'replacement dispatch without the approval pair',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: {
              expected_sha: sha,
              mode: 'replacement',
              ...replacementInputs,
            },
          }),
        ),
        () => writingAuthority(),
      ),
    /needs the expected destination package id and the seed digest/,
  );
  expectReject(
    'replacement dispatch without the prior identity',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: { ...trustedEvent().inputs, mode: 'replacement' },
          }),
        ),
        () => writingAuthority(),
      ),
    /carries no approved prior run identity/,
  );
  expectReject(
    'writing authority from a preflight dispatch',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: { ...trustedEvent().inputs, mode: 'preflight' },
          }),
        ),
        () => writingAuthority(),
      ),
    /does not authorise the writing destination check/,
  );
  // The dedicated read-only replacement mode is admitted by the admission guard
  // but must never be able to reach a writing check.
  expectReject(
    'writing authority from a replacement-preflight dispatch',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: {
              ...trustedEvent().inputs,
              mode: 'replacement-preflight',
              ...replacementInputs,
            },
          }),
        ),
        () => writingAuthority(),
      ),
    /does not authorise the writing destination check/,
  );
  // The read-only replacement authority accepts both the dedicated
  // `replacement-preflight` mode and the writing `replacement` mode, and only
  // those: a plain preflight or qualify dispatch cannot run the admission.
  assert.deepEqual(
    withEnv(
      publishEvent(
        trustedEvent({
          inputs: {
            ...trustedEvent().inputs,
            mode: 'replacement-preflight',
            ...replacementInputs,
          },
        }),
      ),
      () => replacementAuthority(),
    ),
    {
      dispatchMode: 'replacement-preflight',
      replacement: {
        runId: priorRunId,
        attempt: priorAttempt,
        tag: priorTag,
        digest: priorDigest,
        commit: priorCommit,
      },
      expectedPackageId: 4242,
      expectedSeedDigest: digest,
    },
  );
  assert.equal(
    withEnv(
      publishEvent(
        trustedEvent({
          inputs: {
            ...trustedEvent().inputs,
            mode: 'replacement',
            ...replacementInputs,
          },
        }),
      ),
      () => replacementAuthority(),
    ).dispatchMode,
    'replacement',
  );
  expectReject(
    'replacement authority from a plain preflight dispatch',
    () => withEnv(publishEvent(trustedEvent()), () => replacementAuthority()),
    /is not a replacement dispatch mode/,
  );
  expectReject(
    'replacement authority from a qualify dispatch',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: {
              ...trustedEvent().inputs,
              mode: 'qualify',
              ...replacementInputs,
            },
          }),
        ),
        () => replacementAuthority(),
      ),
    /is not a replacement dispatch mode/,
  );
  expectReject(
    'replacement authority without the prior identity',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: {
              ...trustedEvent().inputs,
              mode: 'replacement-preflight',
            },
          }),
        ),
        () => replacementAuthority(),
      ),
    /carries no approved prior run identity/,
  );
  expectReject(
    'replacement authority without the approval pair',
    () =>
      withEnv(
        publishEvent(
          trustedEvent({
            inputs: {
              expected_sha: sha,
              mode: 'replacement-preflight',
              ...replacementInputs,
            },
          }),
        ),
        () => replacementAuthority(),
      ),
    /needs the expected destination package id and the seed digest/,
  );
  expectReject(
    'writing authority without a trusted payload',
    () => withEnv({ GITHUB_EVENT_PATH: undefined }, () => writingAuthority()),
    /trusted dispatch payload is missing/,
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

// The dispatch authority for the mode-aware publication checks. Offline probes
// exercise the pure assertions through the self-test; the CLI offline path only
// supports the non-replacement rule set.
function resolveDispatchAuthority() {
  if (process.env.GITHUB_EVENT_PATH === undefined) {
    return { dispatchMode: 'qualify', replacement: null };
  }
  return writingAuthority();
}

// The writing authority for `destination --mode require`. Explicit arguments
// exist only for offline probes: when either is supplied the event payload is
// not consulted. In the workflow no argument is ever passed, so the authority
// always comes from the trusted event payload.
function resolveWritingAuthority() {
  const expectedPackageId = optionalApproval(
    argument('expected-package-id'),
    assertExpectedPackageId,
  );
  const expectedSeedDigest = optionalApproval(
    argument('expected-seed-digest'),
    assertExpectedSeedDigest,
  );
  if (expectedPackageId !== null || expectedSeedDigest !== null) {
    return {
      dispatchMode: 'offline',
      replacement: null,
      expectedPackageId,
      expectedSeedDigest,
    };
  }
  if (process.env.GITHUB_EVENT_PATH === undefined) {
    throw new Error(
      'No trusted dispatch payload and no explicit destination approval; refusing to continue.',
    );
  }
  return writingAuthority();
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
    case 'destination': {
      const mode = argument('mode') ?? 'preflight';
      const { expectedPackageId, expectedSeedDigest } =
        mode === 'require' ? resolveWritingAuthority() : resolveApproval(mode);
      await destinationGuard({ mode, expectedPackageId, expectedSeedDigest });
      return;
    }
    case 'replacement-admission':
      await replacementAdmissionGuard();
      return;
    case 'publication-precheck':
      await publicationPrecheckGuard();
      return;
    case 'candidate-version':
      await candidateVersionGuard(
        argument('tag'),
        argument('digest'),
        argument('phase') ?? 'after',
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
