import { spawnSync } from 'node:child_process';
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

function cli() {
  const [mode, argument] = process.argv.slice(2);
  if (mode === 'tag-commit') {
    try {
      tagCommitGuard(argument);
    } catch (error) {
      console.error(`FAIL ${error?.message ?? error}`);
      process.exitCode = 1;
    }
    return;
  }
  if (mode === 'beta-ci') {
    betaCiGuard().catch((error) => {
      console.error(`FAIL ${error?.message ?? error}`);
      process.exitCode = 1;
    });
    return;
  }
  main();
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
