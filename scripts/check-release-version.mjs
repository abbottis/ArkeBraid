import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// The release path reuses the candidate-qualification guard utilities that are
// genuinely generic, wholesale, without editing that separate workstream's file
// or broadening it to releases: the digest and platform checks, the
// single-manifest check and the protected-main run/check binding. The checks
// that hardcode the qualification image or package stay qualification-only, so
// the release keeps its own image- and workflow-specific variants of those.
import {
  assertPlatform,
  assertProtectedMainCheck,
  assertProtectedMainRun,
  assertSingleManifest,
  digestHex,
  requireDigest,
  requireHexSha,
  REQUIRED_CHECK,
} from './qualification-guards.mjs';

export {
  assertPlatform,
  assertProtectedMainCheck,
  assertProtectedMainRun,
  assertSingleManifest,
  digestHex,
  requireDigest,
  requireHexSha,
  REQUIRED_CHECK,
};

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

// --- Protected main binding (modern release route only) -------------------
//
// A modern release must be traceable to the exact successful protected `main`
// push of `ci.yml`. The ancestry check and the loose "baseline succeeded"
// query are not enough: neither binds the baseline conclusion to the run that
// actually built that commit on `main`. The binding itself is reused from the
// candidate-qualification guards above (`assertProtectedMainRun`,
// `assertProtectedMainCheck`); only the release-specific trusted-context
// binding is defined here.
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

function headCommit() {
  return git(['rev-parse', 'HEAD']).trim();
}

const SHA_PATTERN = /^[0-9a-f]{40}$/;

// The live tag as the remote reports it. One `git ls-remote` query names both
// the raw ref and its peeled ref, so a single call yields the object the tag
// points at (an annotated tag object, or the commit itself for a lightweight
// tag) together with, for an annotated tag only, the commit it peels to. The
// reply is validated structurally before any value is used: a missing raw ref,
// a duplicate or unexpected ref name, a malformed object id, or a listing that
// claims the same object for both refs fails closed instead of matching.
export function remoteTagRefPatterns(tag) {
  if (typeof tag !== 'string' || tag.length === 0) {
    throw new Error('A release tag argument is required.');
  }
  return [`refs/tags/${tag}`, `refs/tags/${tag}^{}`];
}

/**
 * @param {{ tag: unknown, listing: unknown }} input
 * @returns {{ raw: string, peeled: string | undefined, commit: string }}
 */
export function assertRemoteTagRefs({ tag, listing }) {
  const [rawRef, peeledRef] = remoteTagRefPatterns(tag);
  if (typeof listing !== 'string' || listing.trim().length === 0) {
    throw new Error(
      `The remote did not report the tag ${String(tag)}; failing closed.`,
    );
  }
  const reported = new Map();
  for (const line of listing.trim().split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 2) {
      throw new Error(
        `The remote tag listing for ${String(tag)} is malformed.`,
      );
    }
    const [value, name] = fields;
    if (!SHA_PATTERN.test(value)) {
      throw new Error(
        `The remote tag listing for ${String(tag)} has a malformed object id.`,
      );
    }
    if (name !== rawRef && name !== peeledRef) {
      throw new Error(
        `The remote tag listing for ${String(tag)} reported the unexpected ref ${name}.`,
      );
    }
    if (reported.has(name)) {
      throw new Error(
        `The remote tag listing for ${String(tag)} reported ${name} more than once.`,
      );
    }
    reported.set(name, value);
  }
  const raw = reported.get(rawRef);
  if (raw === undefined) {
    throw new Error(
      `The remote did not report the raw tag ref ${rawRef}; failing closed.`,
    );
  }
  const peeled = reported.get(peeledRef);
  if (peeled === raw) {
    throw new Error(
      `The remote reported ${rawRef} and ${peeledRef} as the same object.`,
    );
  }
  // A lightweight tag has no peeled ref, so its raw ref is the commit itself.
  return { raw, peeled, commit: peeled ?? raw };
}

function remoteTagRefs(tag) {
  return assertRemoteTagRefs({
    tag,
    listing: git(['ls-remote', 'origin', ...remoteTagRefPatterns(tag)]),
  });
}

function tagCommitGuard(tag) {
  if (typeof tag !== 'string' || tag.length === 0) {
    throw new Error('A release tag argument is required.');
  }
  const head = headCommit();
  assertTagPeelsToCommit({
    tag,
    expectedSha: head,
    peeledSha: remoteTagRefs(tag).commit,
  });
  console.log(`PASS the live tag ${tag} peels to ${head}`);
}

async function releaseCiGuard() {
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
  return suiteId;
}

/**
 * Bind the trusted push-event context of the release run to the checked-out
 * revision, the live peeled tag and the protected `main` push of the same
 * revision. Every value comes from the GitHub Actions environment or from the
 * event payload GitHub itself wrote; nothing here is derived from the tag name
 * alone, so a retagged or force-moved release cannot satisfy it.
 *
 * @param {{ repository: unknown, event: unknown, ref: unknown, refName: unknown, sha: unknown, payload: unknown, head: unknown, rawTag: unknown, peeledSha: unknown, resolveRemoteTag: unknown }} input
 */
export function assertReleasePushContext({
  repository,
  event,
  ref,
  refName,
  sha,
  payload,
  head,
  rawTag,
  peeledSha,
  resolveRemoteTag,
}) {
  assertAuthorisedReleaseTag({ repository, tag: refName });
  requireHexSha(sha, 'the trusted run commit');
  requireHexSha(head, 'the checked-out revision');
  if (event !== 'push') {
    throw new Error(
      `A release must be triggered by a push event, not ${String(event)}.`,
    );
  }
  if (ref !== `refs/tags/${refName}`) {
    throw new Error(
      `The trusted run ref ${String(ref)} does not name the tag ${String(refName)}.`,
    );
  }
  if (sha !== head) {
    throw new Error(
      `The trusted run commit ${sha} does not equal the checked-out revision ${head}.`,
    );
  }
  let liveRawTag = rawTag;
  let livePeeledSha = peeledSha;
  // The live remote refs are read lazily, after every network-free check has
  // passed, so an unauthorised or malformed run never reaches the remote.
  if (liveRawTag === undefined && livePeeledSha === undefined) {
    if (typeof resolveRemoteTag !== 'function') {
      throw new Error('The live remote tag refs are required.');
    }
    ({ raw: liveRawTag, commit: livePeeledSha } = resolveRemoteTag());
  }
  requireHexSha(liveRawTag, `the live tag ${String(refName)}`);
  assertTagPeelsToCommit({
    tag: refName,
    expectedSha: head,
    peeledSha: livePeeledSha,
  });
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload)
  ) {
    throw new Error('The trusted push event payload is missing or malformed.');
  }
  if (payload.ref !== ref) {
    throw new Error(
      'The push event payload does not describe the trusted release tag.',
    );
  }
  // A push payload names the object the push recorded for the ref. This run
  // only observed that the recorded value did not equal the peeled commit, so
  // both live objects are accepted here: the peeled commit and the raw tag
  // object. Anything else - a stale object from an earlier push of the same
  // tag, a foreign id, another revision - still fails closed, because both
  // accepted values are the ones the live remote actually reports.
  if (payload.after !== livePeeledSha && payload.after !== liveRawTag) {
    throw new Error(
      'The push event commit does not equal the trusted run commit.',
    );
  }
  if (payload.deleted === true) {
    throw new Error('The push event deleted the release tag.');
  }
}

/**
 * Read the trusted push-event context from the GitHub Actions environment. The
 * event payload is the JSON file GitHub wrote for this run.
 *
 * @returns {{ repository: unknown, event: unknown, ref: unknown, refName: unknown, sha: unknown, payload: unknown }}
 */
function trustedPushContext() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  let payload;
  if (typeof eventPath === 'string' && eventPath.length > 0) {
    payload = JSON.parse(readFileSync(eventPath, 'utf8'));
  }
  return {
    repository: process.env.GITHUB_REPOSITORY,
    event: process.env.GITHUB_EVENT_NAME,
    ref: process.env.GITHUB_REF,
    refName: process.env.GITHUB_REF_NAME,
    sha: process.env.GITHUB_SHA,
    payload,
  };
}

// --- Release publication authority and immutable digest binding -----------
//
// `assertReleaseVersion`/`assertReleaseTag` deliberately accept every
// well-formed X.Y.Z or X.Y.Z-beta.N tag, so the validator stays general.
// Publication is narrower and fails closed: only the exact authorised beta tag
// and the exact authorised stable tags are published through the modern route,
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
// The SPDX SBOM attestation predicate produced by actions/attest@v4.2.2 for an
// SPDX-2.3 document. `gh attestation verify --predicate-type` compares this
// string exactly, so the unversioned `https://spdx.dev/Document` never matches.
export const SPDX_PREDICATE = 'https://spdx.dev/Document/v2.3';
export const INTOTO_PAYLOAD_TYPE = 'application/vnd.in-toto+json';
export const INTOTO_STATEMENT_TYPE = 'https://in-toto.io/Statement/v1';
export const WORKFLOW_BUILD_TYPE =
  'https://actions.github.io/buildtypes/workflow/v1';
// The reviewed release notes live at a repository path derived from the tag.
export const RELEASE_NOTES_DIRECTORY = 'docs/releases';
// The published workspace packages are scoped to the product name @arkebraid
// (packages/* and apps/*), which is not the GitHub owner, so the npm scope is a
// literal and must not be derived from the repository slug.
export const PRODUCT_NPM_SCOPE = 'pkg:npm/%40arkebraid/';
// An image configuration is a few KiB. The bound keeps a hostile or corrupt
// registry response from being buffered or parsed unbounded.
export const BLOB_MAX_BYTES = 8 * 1024 * 1024;
export const BLOB_MAX_REDIRECTS = 5;
// The only beta tag the release workflow may publish. A future reviewed policy
// change is required before any other beta tag can be published.
export const AUTHORISED_BETA_TAGS = Object.freeze(['v1.0.0-beta.1']);
// The exact stable tags that enter the same modern release route as the
// authorised beta. Each listed tag is an individually reviewed release, and
// every other stable tag keeps the legacy behaviour. A future reviewed policy
// change is required before any other stable tag can use the verified build,
// sign, verify and finalise path.
export const MODERN_STABLE_TAGS = Object.freeze(['v1.0.0', 'v1.0.1']);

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
 * Require one of the exact authorised stable release tags from the canonical
 * repository. Every other stable tag is rejected here, so it keeps the legacy
 * behaviour and never enters the verified modern route.
 *
 * @param {{ repository: unknown, tag: unknown }} input
 */
export function assertAuthorisedStableTag({ repository, tag }) {
  if (repository !== CANONICAL_REPOSITORY) {
    throw new Error(
      `The release repository must be ${CANONICAL_REPOSITORY}, not ${String(repository)}.`,
    );
  }
  if (typeof tag !== 'string' || tag.length === 0) {
    throw new Error('A stable release tag argument is required.');
  }
  const version = tag.startsWith('v') ? tag.slice(1) : tag;
  if (classifyReleaseVersion(version) !== 'stable') {
    throw new Error(
      `The stable release tag ${tag} must be an X.Y.Z release tag.`,
    );
  }
  if (!MODERN_STABLE_TAGS.includes(tag)) {
    throw new Error(
      `The stable tag ${tag} does not use the verified release path; only ${MODERN_STABLE_TAGS.join(', ')} does until a reviewed policy changes this.`,
    );
  }
}

/**
 * Require an authorised release tag and return the channel that governs its
 * publication: 'beta' for the authorised prerelease, 'stable' for an exact
 * authorised stable release. Anything else fails closed here.
 *
 * @param {{ repository: unknown, tag: unknown }} input
 * @returns {'beta' | 'stable'}
 */
export function assertAuthorisedReleaseTag({ repository, tag }) {
  if (classifyReleaseTag(tag) === 'beta') {
    assertAuthorisedBetaTag({ repository, tag });
    return 'beta';
  }
  assertAuthorisedStableTag({ repository, tag });
  return 'stable';
}

/**
 * Classify a release tag into its publication route. The modern route is the
 * proven build, sign, verify and finalise path shared by the authorised beta
 * and the exact authorised stable releases; every other stable tag keeps the
 * legacy path; and any other beta tag fails closed before anything is built or
 * pushed.
 *
 * The modern tags are closed to the canonical repository. Every other
 * stable tag keeps the historical legacy behaviour, which accepts the
 * configured repository and pushes to that repository's own image, so a fork
 * that publishes one of its own stable tags still takes the legacy path. That
 * grants no modern authority: a fork can never reach the build, sign, verify or
 * finalise jobs, because those require the canonical repository and the exact
 * authorised tag.
 *
 * @param {{ repository: unknown, tag: unknown }} input
 * @returns {{ modern: boolean, channel: 'beta' | 'stable' | 'legacy' }}
 */
export function classifyReleaseRoute({ repository, tag }) {
  const channel = classifyReleaseTag(tag);
  if (channel === 'beta') {
    assertAuthorisedBetaTag({ repository, tag });
    return { modern: true, channel: 'beta' };
  }
  if (channel === 'stable') {
    if (MODERN_STABLE_TAGS.includes(tag)) {
      assertAuthorisedStableTag({ repository, tag });
      return { modern: true, channel: 'stable' };
    }
    return { modern: false, channel: 'legacy' };
  }
  throw new Error(
    `The release tag ${String(tag)} is not an X.Y.Z release or X.Y.Z-beta.N prerelease tag.`,
  );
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
 * Require that no published image exists at the authorised release tag. A missing
 * tag (404) is the only answer that permits publication; an existing image is
 * never overwritten and any other answer fails closed.
 *
 * @param {{ tag: unknown, status: unknown, digest: unknown }} input
 */
export function assertReleaseImageAbsent({ tag, status, digest }) {
  if (status === 404) return;
  if (status === 200) {
    throw new Error(
      `The release image tag ${String(tag)} already exists${typeof digest === 'string' ? ` at ${digest}` : ''}; refusing to overwrite a published release image.`,
    );
  }
  throw new Error(
    `The registry answered HTTP ${String(status)} for ${String(tag)}; failing closed instead of treating it as absent.`,
  );
}

/**
 * Require that no GitHub release already exists for the authorised release tag.
 * An explicit 404 from the canonical public API is the only answer that permits
 * publication: an existing release is never overwritten, and a network failure,
 * a 403 or 429 rate limit, or any other status fails closed instead of being
 * treated as absence.
 *
 * @param {{ repository: unknown, tag: unknown, status: unknown }} input
 */
export function assertReleaseAbsent({ repository, tag, status }) {
  assertAuthorisedReleaseTag({ repository, tag });
  if (status === 404) return;
  if (status === 200) {
    throw new Error(
      `The release ${String(tag)} already exists in ${String(repository)}, refusing to overwrite a published release.`,
    );
  }
  throw new Error(
    `The release lookup for ${String(tag)} in ${String(repository)} did not return 404 (HTTP ${String(status)}); failing closed instead of treating it as absent.`,
  );
}

/**
 * Require the release channel the finalisation job consumes to be exactly one
 * of the two authorised channels. The beta channel is the existing prerelease
 * route and the stable channel is one of the exact authorised stable tags, so
 * an unknown channel fails closed instead of publishing with the wrong flags.
 *
 * @param {unknown} channel
 */
export function assertReleaseChannel(channel) {
  if (channel === 'beta' || channel === 'stable') return channel;
  throw new Error(
    `The release channel ${String(channel)} is not authorised; refusing to finalise.`,
  );
}

/**
 * Model the finalisation gate: the authorised release tag, the channel that
 * matches it and the digest are required and the image signature and
 * attestations must already be verified. The workflow enforces the same
 * ordering with `needs: [publish, verify]`; this guard makes the sequencing and
 * the channel cross-check explicit and testable offline.
 *
 * @param {{ repository: unknown, tag: unknown, channel: unknown, digest: unknown, verified: unknown }} input
 */
export function assertReleaseFinalisation({
  repository,
  tag,
  channel,
  digest,
  verified,
}) {
  assertAuthorisedReleaseTag({ repository, tag });
  assertReleaseChannel(channel);
  if (channel !== classifyReleaseTag(tag)) {
    throw new Error(
      `The finalisation channel ${String(channel)} does not match the ${String(classifyReleaseTag(tag))} tag ${String(tag)}.`,
    );
  }
  requireDigest(digest, 'the published digest');
  if (verified !== true) {
    throw new Error(
      'The release image signature and attestations must be verified before the release is created.',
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
  const purls = [];
  for (const entry of packages) {
    for (const reference of entry?.externalRefs ?? []) {
      if (reference?.referenceType !== 'purl') continue;
      const locator = reference.referenceLocator;
      if (typeof locator !== 'string' || !locator.startsWith('pkg:')) continue;
      purls.push(locator);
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
  // The inventory must contain this repository's own workspace packages. A
  // generic base image, a different project or an empty scan does not prove
  // that the published image was built from the checked-out revision. The
  // scope is the literal product scope, because the workspace packages are
  // published under @arkebraid and not under the GitHub owner name.
  if (!purls.some((locator) => locator.startsWith(PRODUCT_NPM_SCOPE))) {
    throw new Error(
      `The SPDX document has no ${PRODUCT_NPM_SCOPE} workspace package, so it is not an inventory of this repository's own application.`,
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
 * Extract and decode the single hydrated Sigstore bundle from a
 * `gh attestation verify --format json` result. The raw attestation listing is
 * never used: it answers with a temporary signed bundle pointer instead of a
 * bundle object.
 *
 * @param {unknown} result
 * @param {string} label
 */
function hydratedStatement(result, label) {
  const entries = Array.isArray(result)
    ? result
    : Array.isArray(result?.verificationResults)
      ? result.verificationResults
      : null;
  if (!entries || entries.length === 0) {
    throw new Error(
      `The ${label} verification result is not a non-empty array.`,
    );
  }
  const entry = entries[0] ?? {};
  const bundle = entry.attestation?.bundle ?? entry.bundle;
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    throw new Error(`The verified ${label} carries no hydrated bundle.`);
  }
  const envelope = bundle.dsseEnvelope;
  const payload = envelope?.payload;
  if (typeof payload !== 'string' || payload.length === 0) {
    throw new Error(`The verified ${label} bundle has no DSSE payload.`);
  }
  if (envelope?.payloadType !== INTOTO_PAYLOAD_TYPE) {
    throw new Error(
      `The verified ${label} bundle has an unexpected DSSE payload type: ${String(envelope?.payloadType)}.`,
    );
  }
  let statement;
  try {
    statement = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
  } catch {
    throw new Error(`The verified ${label} payload is not a JSON statement.`);
  }
  return { statement, bundle };
}

/**
 * Require the verified SLSA provenance attestation to carry a hydrated bundle
 * whose single subject is the published image at the published digest, and
 * whose build definition proves the exact release workflow, tag ref, commit and
 * hosted runner that produced it.
 *
 * @param {{ result: unknown, digest: unknown, image: unknown, ref: unknown, commit: unknown }} input
 */
export function assertReleaseProvenanceStatement({
  result,
  digest,
  image,
  ref,
  commit,
}) {
  requireDigest(digest, 'published digest');
  requireHexSha(commit, 'the published commit');
  assertReleaseImage(image);
  const { statement, bundle } = hydratedStatement(result, 'provenance');
  if (statement?._type !== INTOTO_STATEMENT_TYPE) {
    throw new Error(
      `The verified provenance has an unexpected statement type: ${String(statement?._type)}.`,
    );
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
  if (subjects[0]?.name !== image) {
    throw new Error(
      `The verified provenance names ${String(subjects[0]?.name)}, not the published image ${image}.`,
    );
  }
  if (subjects[0]?.digest?.sha256 !== digestHex(digest)) {
    throw new Error(
      'The verified provenance subject does not bind the published digest.',
    );
  }
  const predicate = statement.predicate ?? {};
  const buildDefinition = predicate.buildDefinition ?? {};
  if (buildDefinition.buildType !== WORKFLOW_BUILD_TYPE) {
    throw new Error(
      `The verified provenance build type is ${String(buildDefinition.buildType)}, not the GitHub Actions workflow build type.`,
    );
  }
  const external = buildDefinition.externalParameters ?? {};
  const workflow = external.workflow ?? {};
  if (workflow.path !== RELEASE_WORKFLOW_PATH) {
    throw new Error(
      `The verified provenance was produced by ${String(workflow.path)}, not ${RELEASE_WORKFLOW_PATH}.`,
    );
  }
  if (workflow.ref !== ref) {
    throw new Error(
      `The verified provenance was produced for ${String(workflow.ref)}, not ${String(ref)}.`,
    );
  }
  if (workflow.repository !== `https://github.com/${CANONICAL_REPOSITORY}`) {
    throw new Error(
      `The verified provenance was produced for ${String(workflow.repository)}, not ${CANONICAL_REPOSITORY}.`,
    );
  }
  const internal = buildDefinition.internalParameters ?? {};
  const github = internal.github ?? {};
  if (github.event_name !== 'push') {
    throw new Error(
      `The verified provenance was produced by a ${String(github.event_name)} event, not a tag push.`,
    );
  }
  if (github.runner_environment !== 'github-hosted') {
    throw new Error(
      `The verified provenance used the ${String(github.runner_environment)} runner environment, not the hosted runner.`,
    );
  }
  const runDetails = predicate.runDetails ?? {};
  const builder = `https://github.com/${CANONICAL_REPOSITORY}/${RELEASE_WORKFLOW_PATH}@${ref}`;
  if (runDetails.builder?.id !== builder) {
    throw new Error(
      `The verified provenance builder is ${String(runDetails.builder?.id)}, not ${builder}.`,
    );
  }
  const dependencies = Array.isArray(buildDefinition.resolvedDependencies)
    ? buildDefinition.resolvedDependencies
    : [];
  const dependency = dependencies.find(
    (entry) =>
      entry?.uri === `git+https://github.com/${CANONICAL_REPOSITORY}@${ref}`,
  );
  if (!dependency) {
    throw new Error(
      `The verified provenance has no resolved dependency on the release tag ${String(ref)}.`,
    );
  }
  if (dependency.digest?.gitCommit !== commit) {
    throw new Error(
      `The verified provenance resolved ${String(dependency.digest?.gitCommit)}, not the published commit ${commit}.`,
    );
  }
  return {
    predicate: statement.predicateType,
    subject: subjects[0].name,
    bundle,
  };
}

/**
 * Require the verified SPDX SBOM attestation to carry a hydrated bundle whose
 * single subject is the published image at the published digest and whose
 * embedded SPDX document is a real inventory of this image. This is checked
 * independently of the locally generated document the sign job produced.
 *
 * @param {{ result: unknown, digest: unknown, image: unknown }} input
 */
export function assertReleaseSpdxAttestation({ result, digest, image }) {
  requireDigest(digest, 'published digest');
  assertReleaseImage(image);
  const { statement } = hydratedStatement(result, 'SPDX attestation');
  if (statement?._type !== INTOTO_STATEMENT_TYPE) {
    throw new Error(
      `The verified SPDX attestation has an unexpected statement type: ${String(statement?._type)}.`,
    );
  }
  if (statement?.predicateType !== SPDX_PREDICATE) {
    throw new Error(
      `The verified SPDX attestation has an unexpected predicate: ${String(statement?.predicateType)}.`,
    );
  }
  const subjects = Array.isArray(statement.subject) ? statement.subject : [];
  if (subjects.length !== 1) {
    throw new Error(
      'The verified SPDX attestation does not have exactly one subject.',
    );
  }
  if (subjects[0]?.name !== image) {
    throw new Error(
      `The verified SPDX attestation names ${String(subjects[0]?.name)}, not the published image ${image}.`,
    );
  }
  if (subjects[0]?.digest?.sha256 !== digestHex(digest)) {
    throw new Error(
      'The verified SPDX attestation subject does not bind the published digest.',
    );
  }
  const summary = assertReleaseSpdxDocument(statement.predicate, digest);
  return {
    predicate: statement.predicateType,
    subject: subjects[0].name,
    packages: summary.packages,
  };
}

/**
 * Require a published image reference to be the one image this workflow may
 * publish.
 *
 * @param {unknown} image
 */
export function assertReleaseImage(image) {
  if (image !== CANONICAL_IMAGE) {
    throw new Error(
      `The published image must be ${CANONICAL_IMAGE}, not ${String(image)}.`,
    );
  }
}

/**
 * Require the published manifest to be a single-platform image manifest (never
 * an index or a manifest list), to resolve the exact digest, and to carry the
 * platform, revision and version of the authorised release. A child
 * manifest of an index is not proof of the published subject, and an index is
 * not proof of a single platform, so both fail closed.
 *
 * @param {{ manifest: unknown, config: unknown, digest: unknown, revision: unknown, version: unknown, tag: unknown }} input
 */
export function assertPublishedReleaseManifest({
  manifest,
  config,
  digest,
  revision,
  version,
  tag,
}) {
  requireDigest(digest, 'the published digest');
  requireHexSha(revision, 'the published revision');
  if (version !== tag.slice(1)) {
    throw new Error(
      `The published manifest version ${String(version)} does not match the tag ${String(tag)}.`,
    );
  }
  if (classifyReleaseVersion(version) === undefined) {
    throw new Error(
      `The published version ${String(version)} is not a release version.`,
    );
  }
  const mediaType = assertSingleManifest(manifest?.mediaType);
  if (typeof manifest?.config?.digest !== 'string') {
    throw new Error(
      `The published manifest for ${String(tag)} has no image configuration.`,
    );
  }
  let actual;
  try {
    actual = typeof config === 'string' ? JSON.parse(config) : config;
  } catch {
    throw new Error(
      `The published image configuration for ${String(tag)} is not JSON.`,
    );
  }
  assertPlatform({ os: actual?.os, architecture: actual?.architecture });
  const labels = actual?.config?.Labels ?? actual?.config?.labels ?? {};
  if (labels['org.opencontainers.image.revision'] !== revision) {
    throw new Error(
      `The published image revision for ${String(tag)} is ${String(labels['org.opencontainers.image.revision'])}, not ${revision}.`,
    );
  }
  if (labels['org.opencontainers.image.version'] !== version) {
    throw new Error(
      `The published image version for ${String(tag)} is ${String(labels['org.opencontainers.image.version'])}, not ${version}.`,
    );
  }
  return { mediaType, platform: `${actual.os}/${actual.architecture}` };
}

/**
 * The exact repository path of the reviewed release notes for a release tag. The
 * path is derived from the authorised tag, never passed in, so the notes cannot
 * be swapped for a different version's packet.
 *
 * @param {unknown} tag
 * @returns {string}
 */
export function releaseNotesPath(tag) {
  assertAuthorisedReleaseTag({ repository: CANONICAL_REPOSITORY, tag });
  return `${RELEASE_NOTES_DIRECTORY}/${tag}.md`;
}

/**
 * Require the reviewed release notes for the authorised release tag to exist in
 * this checkout. The version pull request adds the public notes packet; until
 * it lands the release path must fail before it builds or pushes
 * anything. The notes are composed with runtime digest and run metadata, which
 * is why the static file itself is not expected to contain them.
 *
 * @param {{ tag: unknown, content: unknown }} input
 */
export function assertReleaseNotes({ tag, content }) {
  const path = releaseNotesPath(tag);
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new Error(
      `The reviewed release notes for ${String(tag)} are absent at ${path}; this release is not prepared.`,
    );
  }
  if (content.length > 65536) {
    throw new Error(`The release notes at ${path} exceed 64 KiB.`);
  }
  return path;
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
async function registryToken(repository) {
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
  return token;
}

async function registryManifest(repository, reference) {
  const token = await registryToken(repository);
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
  const body = bytes.toString('utf8');
  let mediaType;
  try {
    mediaType = JSON.parse(body).mediaType;
  } catch {
    mediaType = undefined;
  }
  mediaType ??= response.headers.get('content-type')?.split(';')[0]?.trim();
  return { status: 200, digest, mediaType, body };
}

// Verify the raw image configuration bytes before anything parses them. The
// descriptor digest is the content address the registry resolved, so the bytes
// must hash to exactly that digest and stay within the size bound.
export function assertBlobBytes(bytes, digest) {
  requireDigest(digest, 'the requested image configuration digest');
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buffer.length > BLOB_MAX_BYTES) {
    throw new Error(
      `The image configuration is ${buffer.length} bytes, larger than the ${BLOB_MAX_BYTES}-byte limit; failing closed.`,
    );
  }
  const actual = `sha256:${createHash('sha256').update(buffer).digest('hex')}`;
  if (actual !== digest) {
    throw new Error(
      `The image configuration bytes hash to ${actual}, not the requested digest ${digest}; failing closed.`,
    );
  }
  return buffer;
}

// Resolve one registry redirect. Only HTTPS locations are followed, and the
// caller must drop the registry credential whenever the origin changes, so a
// redirect can never exfiltrate the token to another host. Only the origin is
// reported, because a temporary redirect target may carry a signed query.
export function assertBlobRedirect({ location, current }) {
  if (typeof location !== 'string' || location.length === 0) {
    throw new Error(
      'The registry redirected without a location; failing closed.',
    );
  }
  const base = new URL(current);
  const next = new URL(location, base);
  if (next.protocol !== 'https:') {
    throw new Error(
      `The registry redirected to the non-HTTPS origin ${next.origin}; failing closed.`,
    );
  }
  return { url: next.href, crossOrigin: next.origin !== base.origin };
}

// Read a response body incrementally and fail as soon as the configured bound is
// crossed, so an absent or inaccurate Content-Length cannot force the whole body
// into memory before it is rejected. Exported so the bound is testable without a
// registry.
export async function readBounded(response, digest) {
  const declared = Number(response.headers.get('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > BLOB_MAX_BYTES) {
    throw new Error(
      `The registry declared ${declared} bytes for the image configuration ${digest}, larger than the ${BLOB_MAX_BYTES}-byte limit; failing closed.`,
    );
  }
  if (response.body === null) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > BLOB_MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Error(
        `The image configuration ${digest} exceeds the ${BLOB_MAX_BYTES}-byte limit while streaming; failing closed.`,
      );
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

// Read an image configuration blob by its content digest. Blobs may be served
// through a redirect, but only over HTTPS and never with the registry
// credential forwarded to a different origin. The bytes are hashed and held to
// the requested digest before they are parsed.
async function registryBlob(repository, digest) {
  requireDigest(digest, 'the image configuration digest');
  const token = await registryToken(repository);
  let url = `https://ghcr.io/v2/${repository}/blobs/${digest}`;
  let authorization = `Bearer ${token}`;
  for (let hop = 0; hop <= BLOB_MAX_REDIRECTS; hop += 1) {
    let response;
    try {
      response = await fetch(url, {
        headers: authorization === null ? {} : { Authorization: authorization },
        redirect: 'manual',
      });
    } catch {
      throw new Error(
        'The registry blob could not be reached; failing closed.',
      );
    }
    if (response.status >= 300 && response.status < 400) {
      const redirect = assertBlobRedirect({
        location: response.headers.get('location'),
        current: url,
      });
      if (redirect.crossOrigin) authorization = null;
      url = redirect.url;
      continue;
    }
    if (response.status !== 200) {
      throw new Error(
        `The registry answered HTTP ${response.status} for the image configuration ${digest}; failing closed.`,
      );
    }
    const declared = Number(
      response.headers.get('content-length') ?? Number.NaN,
    );
    if (Number.isFinite(declared) && declared > BLOB_MAX_BYTES) {
      throw new Error(
        `The registry declared ${declared} bytes for the image configuration ${digest}, larger than the ${BLOB_MAX_BYTES}-byte limit; failing closed.`,
      );
    }
    const bytes = assertBlobBytes(await readBounded(response, digest), digest);
    return bytes.toString('utf8');
  }
  throw new Error(
    `The image configuration ${digest} redirected more than ${BLOB_MAX_REDIRECTS} times; failing closed.`,
  );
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

async function releasePushGuard() {
  const context = trustedPushContext();
  const head = headCommit();
  assertReleasePushContext({
    ...context,
    head,
    // The remote refs are read only after the trusted context is known to be
    // well formed, so a missing or foreign tag reports its own reason instead
    // of reaching the remote.
    resolveRemoteTag: () => remoteTagRefs(context.refName),
  });
  await releaseCiGuard();
  return { ...context, head };
}

async function releaseAuthorityGuard() {
  await releasePushGuard();
  console.log(
    `PASS ${process.env.GITHUB_REF_NAME} is the authorised release tag, peels to the checked-out ${process.env.GITHUB_SHA}, and matches the protected main push run`,
  );
}

async function releaseImageGuard(tag) {
  assertAuthorisedReleaseTag({
    repository: process.env.GITHUB_REPOSITORY,
    tag,
  });
  const result = await registryManifest(imageRepository(), tag);
  assertReleaseImageAbsent({
    tag,
    status: result.status,
    digest: result.digest,
  });
  console.log(`PASS no published beta image exists at ${tag}`);
}

// The exact canonical public API read behind the modern pre-build and pre-push
// gates. Only an explicit 404 for the authorised tag permits publication; a
// network failure, a redirect, a 403 or 429 rate limit or any other status fails
// closed, so a generic `gh` failure is never mistaken for absence.
async function releaseAbsentGuard(tag) {
  assertAuthorisedReleaseTag({
    repository: process.env.GITHUB_REPOSITORY,
    tag,
  });
  const headers = {
    accept: 'application/vnd.github+json',
    'user-agent': 'arkebraid-release-preflight',
  };
  const token = process.env.GH_TOKEN;
  if (typeof token === 'string' && token.length > 0) {
    headers.authorization = `Bearer ${token}`;
  }
  let status;
  try {
    const response = await fetch(
      `https://api.github.com/repos/${process.env.GITHUB_REPOSITORY}/releases/tags/${encodeURIComponent(tag)}`,
      { redirect: 'error', headers },
    );
    status = response.status;
  } catch (error) {
    throw new Error(
      `The release lookup for ${String(tag)} failed (${error?.message ?? error}); failing closed instead of treating it as absent.`,
      { cause: error },
    );
  }
  assertReleaseAbsent({
    repository: process.env.GITHUB_REPOSITORY,
    tag,
    status,
  });
  console.log(`PASS no GitHub release exists at ${tag} (HTTP 404)`);
}

async function releaseDigestGuard(tag, digest) {
  assertAuthorisedReleaseTag({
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

// Resolve the published tag, require the single-platform manifest for the exact
// immutable digest, and read the platform, revision and version back from the
// published image configuration. An index or a manifest list is not proof of a
// single platform and a child manifest is not proof of the published subject,
// so both fail closed.
async function releaseManifestGuard(tag, digest) {
  assertAuthorisedReleaseTag({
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
  let manifest;
  try {
    manifest = JSON.parse(result.body);
  } catch {
    throw new Error(
      `The registry manifest for ${tag} is not JSON; failing closed.`,
    );
  }
  const summary = assertPublishedReleaseManifest({
    manifest,
    config: await registryBlob(imageRepository(), manifest.config.digest),
    digest: result.digest,
    revision: process.env.GITHUB_SHA,
    version: tag.slice(1),
    tag,
  });
  console.log(
    `PASS ${tag} is the single-platform ${summary.mediaType} ${digest} (${summary.platform})`,
  );
}

// The reviewed release notes packet lives in this checkout at a path derived
// from the authorised tag. Until the version pull request adds it, the release
// path must stop before it builds or pushes anything.
function releaseNotesGuard() {
  const tag = process.env.GITHUB_REF_NAME;
  const path = releaseNotesPath(tag);
  let content;
  try {
    content = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  } catch {
    content = undefined;
  }
  assertReleaseNotes({ tag, content });
  console.log(`PASS the reviewed release notes exist at ${path}`);
}

function readVerificationResult(file, label) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(
      `The ${label} verification result at ${file} could not be read: ${error?.message ?? error}`,
      { cause: error },
    );
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(
      `The ${label} verification result at ${file} is not JSON.`,
      {
        cause: error,
      },
    );
  }
}

function releaseSpdxAttestationGuard(file, digest) {
  const summary = assertReleaseSpdxAttestation({
    result: readVerificationResult(file, 'SPDX attestation'),
    digest,
    image: process.env.RELEASE_IMAGE ?? CANONICAL_IMAGE,
  });
  console.log(
    `PASS the verified ${summary.predicate} attestation binds ${digest} as ${summary.subject} with ${summary.packages} packages`,
  );
}

function releaseSpdxGuard(file, digest) {
  const summary = assertReleaseSpdxDocument(
    JSON.parse(readFileSync(file, 'utf8')),
    digest,
  );
  console.log(
    `PASS image-derived SPDX binds ${digest} with ${summary.packages} packages (${summary.application} application, ${summary.operatingSystem} operating-system)`,
  );
}

function releaseSignatureGuard(file, digest, image) {
  const summary = assertReleaseSignatureBundle(
    JSON.parse(readFileSync(file, 'utf8')),
    digest,
    image,
  );
  console.log(
    `PASS the keyless signature binds ${digest} across ${summary.entries} payload entr${summary.entries === 1 ? 'y' : 'ies'}`,
  );
}

function releaseProvenanceGuard(file, out, digest) {
  const summary = assertReleaseProvenanceStatement({
    result: readVerificationResult(file, 'provenance'),
    digest,
    image: process.env.RELEASE_IMAGE ?? CANONICAL_IMAGE,
    ref: process.env.GITHUB_REF,
    commit: process.env.GITHUB_SHA,
  });
  writeFileSync(out, JSON.stringify(summary.bundle), { mode: 0o600 });
  console.log(
    `PASS the verified ${summary.predicate} bundle binds ${digest} as ${summary.subject} to the release workflow, tag and commit`,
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
    // The route is the single exact decision the workflow branches on: the
    // authorised beta and the exact authorised stable tags take the modern
    // route, every other stable tag keeps the legacy path, and any other beta
    // tag fails closed before anything is built or pushed. The output lines
    // are appended to $GITHUB_OUTPUT by the workflow.
    if (mode === 'route') {
      const route = classifyReleaseRoute({
        repository: process.env.GITHUB_REPOSITORY,
        tag: process.env.GITHUB_REF_NAME,
      });
      console.log(`modern=${route.modern}`);
      console.log(`channel=${route.channel}`);
      return;
    }
    if (mode === 'release-ci') {
      releaseCiGuard().catch(fail);
      return;
    }
    const flags = parseFlags(args);
    if (mode === 'release-notes') {
      releaseNotesGuard();
      return;
    }
    // The pre-build gate fails before anything is built or pushed: the exact
    // authorised tag, the checked-out revision and the protected main push must
    // agree, the reviewed release notes must exist in this checkout, and no
    // image may already be published at that tag.
    if (mode === 'release-prepare' || mode === 'release-push') {
      const tag = process.env.GITHUB_REF_NAME;
      const prepare = mode === 'release-prepare';
      (async () => {
        await releaseAuthorityGuard();
        if (prepare) releaseNotesGuard();
        await releaseAbsentGuard(tag);
        await releaseImageGuard(tag);
      })().catch(fail);
      return;
    }
    if (mode === 'release-authority') {
      releaseAuthorityGuard().catch(fail);
      return;
    }
    if (mode === 'release-image') {
      releaseImageGuard(requireFlag(flags, '--tag')).catch(fail);
      return;
    }
    if (mode === 'release-absent') {
      releaseAbsentGuard(requireFlag(flags, '--tag')).catch(fail);
      return;
    }
    if (mode === 'release-manifest') {
      releaseManifestGuard(
        requireFlag(flags, '--tag'),
        requireFlag(flags, '--digest'),
      ).catch(fail);
      return;
    }
    if (mode === 'release-spdx-attestation') {
      releaseSpdxAttestationGuard(
        requireFlag(flags, '--file'),
        requireFlag(flags, '--digest'),
      );
      return;
    }
    if (mode === 'release-digest') {
      releaseDigestGuard(
        requireFlag(flags, '--tag'),
        requireFlag(flags, '--digest'),
      ).catch(fail);
      return;
    }
    if (mode === 'release-spdx') {
      releaseSpdxGuard(
        requireFlag(flags, '--file'),
        requireFlag(flags, '--digest'),
      );
      return;
    }
    if (mode === 'release-signature') {
      releaseSignatureGuard(
        requireFlag(flags, '--file'),
        requireFlag(flags, '--digest'),
        requireFlag(flags, '--image'),
      );
      return;
    }
    if (mode === 'release-provenance') {
      releaseProvenanceGuard(
        requireFlag(flags, '--file'),
        requireFlag(flags, '--out'),
        requireFlag(flags, '--digest'),
      );
      return;
    }
    if (mode === 'release-finalisation') {
      assertReleaseFinalisation({
        repository: process.env.GITHUB_REPOSITORY,
        tag: process.env.GITHUB_REF_NAME,
        channel: requireFlag(flags, '--channel'),
        digest: requireFlag(flags, '--digest'),
        verified: requireFlag(flags, '--verified') === 'true',
      });
      console.log('PASS the verified release tag may be finalised');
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
