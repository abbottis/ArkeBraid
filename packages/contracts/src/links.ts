import { z } from 'zod';

const invalidSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const supportedText = (value: string) =>
  !value.includes('\0') && !invalidSurrogate.test(value);
const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);

/** Authored text stays byte-for-byte intact; only unsupported encodings are rejected. */
const authoredText = (limit: number) =>
  z
    .string()
    .refine((value) => Array.from(value).length <= limit)
    .refine(supportedText);

export const taskExternalLinkIdSchema = z.uuid();
export const taskExternalLinkProviderSchema = z.literal('github');
export const taskExternalLinkKindSchema = z.enum(['pull_request', 'commit']);
export const taskExternalLinkStateSchema = z.enum([
  'open',
  'draft',
  'merged',
  'closed',
]);
export const githubRepoOwnerSchema = z
  .string()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/);
export const githubRepoNameSchema = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/);

const isValidRepoName = (name: string) =>
  githubRepoNameSchema.safeParse(name).success && name !== '.' && name !== '..';

const githubHost = (value: URL) =>
  value.hostname.toLowerCase() === 'github.com';

const repoPath = (value: URL): { owner: string; name: string } | null => {
  if (!githubHost(value)) return null;
  const segments = value.pathname.split('/').filter((part) => part !== '');
  if (segments.length < 2) return null;
  if (segments.some((part) => part === '.' || part === '..')) return null;
  const owner = segments[0]!;
  const rawName = segments[1]!;
  const name = rawName.endsWith('.git')
    ? rawName.slice(0, -'.git'.length)
    : rawName;
  if (!githubRepoOwnerSchema.safeParse(owner).success) return null;
  if (!isValidRepoName(name)) return null;
  return { owner, name };
};

/**
 * Parse a GitHub repository URL (`https`, `ssh` or `git`) into owner and name.
 * Returns `null` for foreign hosts, userinfo-free but malformed paths, invalid
 * owner/name segments and `.git`-suffixed names that collapse to nothing.
 */
export function parseGitHubRepositoryFromUrl(
  repoUrl: string | null,
): { owner: string; name: string } | null {
  if (repoUrl === null) return null;
  const trimmed = repoUrl.trim();
  if (trimmed === '' || !supportedText(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'ssh:' && protocol !== 'git:') {
    return null;
  }
  if (!githubHost(parsed)) return null;
  const segments = parsed.pathname.split('/').filter((part) => part !== '');
  if (segments.length !== 2) return null;
  if (segments.some((part) => part === '.' || part === '..')) return null;
  const owner = segments[0]!;
  const rawName = segments[1]!;
  const name = rawName.endsWith('.git')
    ? rawName.slice(0, -'.git'.length)
    : rawName;
  if (!githubRepoOwnerSchema.safeParse(owner).success) return null;
  if (!isValidRepoName(name)) return null;
  return { owner, name };
}

const pullRequestUrl = (value: URL) => {
  const repo = repoPath(value);
  if (repo === null) return null;
  const segments = value.pathname.split('/').filter((part) => part !== '');
  if (segments.length < 4 || segments[2] !== 'pull') return null;
  const number = segments[3]!;
  if (
    !/^\d+$/u.test(number) ||
    !positiveInteger.safeParse(Number(number)).success
  ) {
    return null;
  }
  return { ...repo, external_ref: number };
};

const commitUrl = (value: URL) => {
  const repo = repoPath(value);
  if (repo === null) return null;
  const segments = value.pathname.split('/').filter((part) => part !== '');
  if (segments.length !== 4 || segments[2] !== 'commit') return null;
  const sha = segments[3]!;
  if (!/^[0-9a-f]{7,40}$/iu.test(sha)) return null;
  return { ...repo, external_ref: sha.toLowerCase() };
};

/**
 * Normalize a user-supplied task link reference into a GitHub pull request or
 * commit. Bare `#123` / `PR #123` and bare commit SHAs require a valid GitHub
 * `defaultRepoUrl`; everything else is rejected conservatively.
 */
export function normalizeGitHubLinkInput(
  ref: string,
  defaultRepoUrl: string | null,
): {
  kind: 'pull_request' | 'commit';
  repo_owner: string;
  repo_name: string;
  external_ref: string;
  url: string;
} | null {
  const trimmed = ref.trim();
  if (trimmed === '' || !supportedText(trimmed)) return null;
  if (/\p{Cc}/u.test(trimmed)) return null;

  if (/^https:\/\//iu.test(trimmed)) {
    if (/\s/u.test(trimmed)) return null;
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol.toLowerCase() !== 'https:') return null;
    if (parsed.username !== '' || parsed.password !== '') return null;
    if (!githubHost(parsed)) return null;
    const pull = pullRequestUrl(parsed);
    if (pull !== null) {
      return {
        kind: 'pull_request',
        repo_owner: pull.owner,
        repo_name: pull.name,
        external_ref: pull.external_ref,
        url: `https://github.com/${pull.owner}/${pull.name}/pull/${pull.external_ref}`,
      };
    }
    const commit = commitUrl(parsed);
    if (commit !== null) {
      return {
        kind: 'commit',
        repo_owner: commit.owner,
        repo_name: commit.name,
        external_ref: commit.external_ref,
        url: `https://github.com/${commit.owner}/${commit.name}/commit/${commit.external_ref}`,
      };
    }
    return null;
  }

  const shorthand = /^([^/]+)\/([^#]+)#(\d+)$/u.exec(trimmed);
  if (shorthand !== null) {
    const owner = shorthand[1]!;
    const rawName = shorthand[2]!;
    const name = rawName.endsWith('.git')
      ? rawName.slice(0, -'.git'.length)
      : rawName;
    const number = shorthand[3]!;
    if (!positiveInteger.safeParse(Number(number)).success) return null;
    if (!githubRepoOwnerSchema.safeParse(owner).success) return null;
    if (!isValidRepoName(name)) return null;
    return {
      kind: 'pull_request',
      repo_owner: owner,
      repo_name: name,
      external_ref: number,
      url: `https://github.com/${owner}/${name}/pull/${number}`,
    };
  }

  const defaultRepo = parseGitHubRepositoryFromUrl(defaultRepoUrl);
  if (defaultRepo === null) return null;

  const issueRef = /^(?:pr\s*)?#(\d+)$/iu.exec(trimmed);
  if (issueRef !== null) {
    const number = issueRef[1]!;
    if (!positiveInteger.safeParse(Number(number)).success) return null;
    return {
      kind: 'pull_request',
      repo_owner: defaultRepo.owner,
      repo_name: defaultRepo.name,
      external_ref: number,
      url: `https://github.com/${defaultRepo.owner}/${defaultRepo.name}/pull/${number}`,
    };
  }

  if (/^[0-9a-f]{7,40}$/iu.test(trimmed)) {
    const sha = trimmed.toLowerCase();
    return {
      kind: 'commit',
      repo_owner: defaultRepo.owner,
      repo_name: defaultRepo.name,
      external_ref: sha,
      url: `https://github.com/${defaultRepo.owner}/${defaultRepo.name}/commit/${sha}`,
    };
  }

  return null;
}

export const taskExternalLinkSchema = z.strictObject({
  id: taskExternalLinkIdSchema,
  workspace_id: z.uuid(),
  project_id: z.uuid(),
  task_id: z.uuid(),
  progress_id: z.uuid().nullable(),
  provider: taskExternalLinkProviderSchema,
  kind: taskExternalLinkKindSchema,
  repo_owner: githubRepoOwnerSchema,
  repo_name: githubRepoNameSchema,
  external_ref: z.string().min(1).max(64),
  url: z.string().min(18).max(2048),
  title: authoredText(300),
  cached_state: taskExternalLinkStateSchema.nullable(),
  cached_synced_at: z.iso.datetime().nullable(),
  created_by_id: z.uuid(),
  created_at: z.iso.datetime(),
});

export const taskExternalLinkCreateSchema = z.strictObject({
  ref: authoredText(2_048)
    .min(1)
    .refine((value) => /\S/u.test(value)),
  progress_id: z.uuid().nullable().default(null),
  title: authoredText(300).default(''),
});

export const taskExternalLinkListResponseSchema = z.strictObject({
  links: z.array(taskExternalLinkSchema),
  returned: integer,
});

export const exportExternalLinkSchema = z.strictObject({
  id: taskExternalLinkIdSchema,
  task_id: z.uuid(),
  progress_id: z.uuid().nullable(),
  provider: taskExternalLinkProviderSchema,
  kind: taskExternalLinkKindSchema,
  repo_owner: githubRepoOwnerSchema,
  repo_name: githubRepoNameSchema,
  external_ref: z.string().min(1).max(64),
  url: z.string().min(18).max(2048),
  title: authoredText(300),
  cached_state: taskExternalLinkStateSchema.nullable(),
  cached_synced_at: z.iso.datetime().nullable(),
  created_by_id: z.uuid(),
  created_at: z.iso.datetime(),
});

export type TaskExternalLink = z.infer<typeof taskExternalLinkSchema>;
export type TaskExternalLinkCreate = z.infer<
  typeof taskExternalLinkCreateSchema
>;
export type TaskExternalLinkListResponse = z.infer<
  typeof taskExternalLinkListResponseSchema
>;
export type TaskExternalLinkState = z.infer<typeof taskExternalLinkStateSchema>;
export type TaskExternalLinkKind = z.infer<typeof taskExternalLinkKindSchema>;
export type ExportExternalLink = z.infer<typeof exportExternalLinkSchema>;
