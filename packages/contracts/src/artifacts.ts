import { z } from 'zod';
import {
  githubRepoNameSchema,
  githubRepoOwnerSchema,
  parseGitHubRepositoryFromUrl,
  taskExternalLinkStateSchema,
} from './links.js';

const invalidSurrogate =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const supportedText = (value: string) =>
  !value.includes('\0') && !invalidSurrogate.test(value);
const text = (limit: number) =>
  z
    .string()
    .refine((value) => Array.from(value).length <= limit)
    .refine(supportedText);

const integer = z.number().int().min(0).max(2_147_483_647);
const positiveInteger = integer.min(1);

/**
 * Structured artifact references widen the legacy GitHub link table. The
 * legacy `pull_request` / `commit` kinds keep their exact meaning; the added
 * kinds cover GitHub CI runs, document/report HTTPS links and a constrained
 * generic HTTPS reference.
 */
export const artifactReferenceKindSchema = z.enum([
  'pull_request',
  'commit',
  'ci_run',
  'document_url',
  'report_url',
  'generic_reference',
]);

export const artifactReferenceProviderSchema = z.enum(['github', 'https']);

export const artifactReferenceGitHubKinds = [
  'pull_request',
  'commit',
  'ci_run',
] as const;

export const artifactReferenceHttpsKinds = [
  'document_url',
  'report_url',
  'generic_reference',
] as const;

export const artifactReferenceIdSchema = z.uuid();

export const artifactReferenceCursorSchema = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));

export const isArtifactReferenceGitHubKind = (
  kind: string,
): kind is (typeof artifactReferenceGitHubKinds)[number] =>
  (artifactReferenceGitHubKinds as readonly string[]).includes(kind);

export const isArtifactReferenceHttpsKind = (
  kind: string,
): kind is (typeof artifactReferenceHttpsKinds)[number] =>
  (artifactReferenceHttpsKinds as readonly string[]).includes(kind);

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
  if (!githubRepoNameSchema.safeParse(name).success) return null;
  if (name === '.' || name === '..') return null;
  return { owner, name };
};

const positiveNumber = (value: string) =>
  /^\d+$/u.test(value) && positiveInteger.safeParse(Number(value)).success;

/**
 * CI run identifiers are large decimal values that exceed the legacy pull
 * request integer bound, so they keep their digits as text with the storage
 * column's length limit instead of being narrowed to a 32-bit number.
 */
const positiveRunId = (value: string) => /^[1-9][0-9]{0,63}$/u.test(value);

const sha = (value: string) => /^[0-9a-f]{7,40}$/iu.test(value);

/**
 * Normalize a user-supplied GitHub artifact reference. Pull requests, commits
 * and CI runs are reduced to their canonical repository identity and URL.
 * Anything foreign, credentialed or ambiguous is rejected without a network
 * request.
 */
export function normalizeGitHubArtifactLinkInput(
  ref: string,
  defaultRepoUrl: string | null,
): {
  kind: 'pull_request' | 'commit' | 'ci_run';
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
    if (parsed.hash !== '') return null;
    const repo = repoPath(parsed);
    if (repo === null) return null;
    const segments = parsed.pathname.split('/').filter((part) => part !== '');
    const base = `https://github.com/${repo.owner}/${repo.name}`;
    if (segments.length >= 4 && segments[2] === 'pull') {
      const number = segments[3]!;
      if (!positiveNumber(number)) return null;
      return {
        kind: 'pull_request',
        repo_owner: repo.owner,
        repo_name: repo.name,
        external_ref: number,
        url: `${base}/pull/${number}`,
      };
    }
    if (segments.length === 4 && segments[2] === 'commit') {
      const value = segments[3]!;
      if (!sha(value)) return null;
      const external_ref = value.toLowerCase();
      return {
        kind: 'commit',
        repo_owner: repo.owner,
        repo_name: repo.name,
        external_ref,
        url: `${base}/commit/${external_ref}`,
      };
    }
    if (
      segments.length === 4 &&
      segments[2] === 'actions' &&
      segments[3] === 'runs'
    ) {
      return null;
    }
    if (
      segments.length === 5 &&
      segments[2] === 'actions' &&
      segments[3] === 'runs'
    ) {
      const runId = segments[4]!;
      if (!positiveRunId(runId)) return null;
      return {
        kind: 'ci_run',
        repo_owner: repo.owner,
        repo_name: repo.name,
        external_ref: runId,
        url: `${base}/actions/runs/${runId}`,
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
    if (!positiveNumber(number)) return null;
    if (!githubRepoOwnerSchema.safeParse(owner).success) return null;
    if (!githubRepoNameSchema.safeParse(name).success) return null;
    if (name === '.' || name === '..') return null;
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
    if (!positiveNumber(number)) return null;
    return {
      kind: 'pull_request',
      repo_owner: defaultRepo.owner,
      repo_name: defaultRepo.name,
      external_ref: number,
      url: `https://github.com/${defaultRepo.owner}/${defaultRepo.name}/pull/${number}`,
    };
  }

  if (sha(trimmed)) {
    const value = trimmed.toLowerCase();
    return {
      kind: 'commit',
      repo_owner: defaultRepo.owner,
      repo_name: defaultRepo.name,
      external_ref: value,
      url: `https://github.com/${defaultRepo.owner}/${defaultRepo.name}/commit/${value}`,
    };
  }

  return null;
}

/**
 * Normalize a new HTTPS artifact URL. Credentials, fragments and query
 * strings are rejected for every typed HTTPS reference. The value is
 * validated offline; no network request is ever made.
 */
export function normalizeHttpsArtifactUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed === '' || !supportedText(trimmed)) return null;
  if (/\p{Cc}/u.test(trimmed) || /\s/u.test(trimmed)) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol.toLowerCase() !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (parsed.hostname === '') return null;
  // Query strings and fragments are not part of any stored HTTPS reference
  // identity. They are rejected for every typed HTTPS reference, including
  // document and report URLs, rather than silently discarded on import.
  if (parsed.search !== '' || parsed.hash !== '') return null;
  const canonical = `https://${parsed.host}${parsed.pathname}`;
  if (canonical.length < 18 || canonical.length > 2048) return null;
  return canonical;
}

const metadataText = (limit: number) => text(limit).min(1).nullable();

export const artifactReferenceSchema = z
  .strictObject({
    id: z.uuid(),
    workspace_id: z.uuid(),
    project_id: z.uuid(),
    task_id: z.uuid(),
    progress_id: z.uuid().nullable(),
    provider: artifactReferenceProviderSchema,
    kind: artifactReferenceKindSchema,
    repo_owner: githubRepoOwnerSchema.nullable(),
    repo_name: githubRepoNameSchema.nullable(),
    external_ref: text(64).nullable(),
    url: text(2_048).min(18),
    title: text(300),
    label: metadataText(120),
    source: text(64).min(1),
    revision: metadataText(64),
    commit: text(40)
      .nullable()
      .refine((value) => value === null || /^[0-9a-f]{7,40}$/u.test(value)),
    version: metadataText(64),
    cached_state: taskExternalLinkStateSchema.nullable(),
    cached_synced_at: z.iso.datetime().nullable(),
    created_by_id: z.uuid(),
    created_at: z.iso.datetime(),
  })
  .refine(
    (value) =>
      (value.provider === 'github') ===
      isArtifactReferenceGitHubKind(value.kind),
  )
  .refine(
    (value) =>
      value.provider !== 'github' ||
      (value.repo_owner !== null &&
        value.repo_name !== null &&
        value.external_ref !== null),
  )
  .refine(
    (value) =>
      value.provider !== 'https' ||
      (value.repo_owner === null &&
        value.repo_name === null &&
        value.external_ref === null),
  );

export const artifactReferenceCreateSchema = z
  .strictObject({
    kind: artifactReferenceKindSchema,
    ref: text(2_048).optional(),
    url: text(2_048).optional(),
    progress_id: z.uuid().nullable().default(null),
    title: text(300).default(''),
    label: metadataText(120).default(null),
    source: text(64).min(1).default('user'),
    revision: metadataText(64).default(null),
    commit: metadataText(40)
      .default(null)
      .refine((value) => value === null || /^[0-9a-f]{7,40}$/u.test(value)),
    version: metadataText(64).default(null),
  })
  .superRefine((value, context) => {
    const github = isArtifactReferenceGitHubKind(value.kind);
    if (github) {
      if (value.ref === undefined && value.url === undefined) {
        context.addIssue({
          code: 'custom',
          message: 'A GitHub artifact reference requires ref or url.',
          path: ['ref'],
        });
      }
    } else if (value.url === undefined) {
      context.addIssue({
        code: 'custom',
        message: 'An HTTPS artifact reference requires url.',
        path: ['url'],
      });
    } else if (value.ref !== undefined) {
      context.addIssue({
        code: 'custom',
        message: 'An HTTPS artifact reference cannot use ref.',
        path: ['ref'],
      });
    }
  });

export const artifactReferenceListQuerySchema = z.strictObject({
  limit: z
    .union([
      z.string().regex(/^(?:[1-9]|10)$/),
      z.number().int().min(1).max(10),
    ])
    .transform((value) => (typeof value === 'string' ? Number(value) : value))
    .default(10),
  cursor: artifactReferenceCursorSchema.optional(),
});

export const projectArtifactReferenceListQuerySchema = z.strictObject({
  limit: z
    .union([
      z.string().regex(/^(?:[1-9]|10)$/),
      z.number().int().min(1).max(10),
    ])
    .transform((value) => (typeof value === 'string' ? Number(value) : value))
    .default(10),
  cursor: artifactReferenceCursorSchema.optional(),
  kind: artifactReferenceKindSchema.optional(),
  q: text(128).trim().min(1).optional(),
});

export const artifactReferenceListResponseSchema = z.strictObject({
  references: z.array(artifactReferenceSchema).max(10),
  returned: integer,
  next_cursor: artifactReferenceCursorSchema.nullable(),
});

export const projectArtifactReferenceSummarySchema = z.strictObject({
  summary: z.strictObject({
    total: integer,
    by_kind: z.record(z.string(), integer),
    by_provider: z.record(z.string(), integer),
  }),
});

export const projectArtifactReferenceSearchResponseSchema =
  artifactReferenceListResponseSchema;

export const projectArtifactReferencePageSchema = z.strictObject({
  references: z.array(artifactReferenceSchema).max(10),
  returned: integer,
  next_cursor: artifactReferenceCursorSchema.nullable(),
  summary: projectArtifactReferenceSummarySchema,
});

export const exportArtifactReferenceSchema = z
  .strictObject({
    id: z.uuid(),
    task_id: z.uuid(),
    progress_id: z.uuid().nullable(),
    provider: artifactReferenceProviderSchema,
    kind: artifactReferenceKindSchema,
    repo_owner: githubRepoOwnerSchema.nullable(),
    repo_name: githubRepoNameSchema.nullable(),
    external_ref: text(64).nullable(),
    url: text(2_048).min(18),
    title: text(300),
    label: metadataText(120),
    source: text(64).min(1),
    revision: metadataText(64),
    commit: text(40)
      .nullable()
      .refine((value) => value === null || /^[0-9a-f]{7,40}$/u.test(value)),
    version: metadataText(64),
    cached_state: taskExternalLinkStateSchema.nullable(),
    cached_synced_at: z.iso.datetime().nullable(),
    created_by_id: z.uuid(),
    created_at: z.iso.datetime(),
  })
  .refine(
    (value) =>
      (value.provider === 'github') ===
      isArtifactReferenceGitHubKind(value.kind),
  )
  .refine(
    (value) =>
      value.provider !== 'github' ||
      (value.repo_owner !== null &&
        value.repo_name !== null &&
        value.external_ref !== null),
  )
  .refine(
    (value) =>
      value.provider !== 'https' ||
      (value.repo_owner === null &&
        value.repo_name === null &&
        value.external_ref === null),
  );

export type ArtifactReference = z.infer<typeof artifactReferenceSchema>;
export type ArtifactReferenceKind = z.infer<typeof artifactReferenceKindSchema>;
export type ArtifactReferenceProvider = z.infer<
  typeof artifactReferenceProviderSchema
>;
export type ArtifactReferenceCreate = z.infer<
  typeof artifactReferenceCreateSchema
>;
export type ArtifactReferenceListQuery = z.output<
  typeof artifactReferenceListQuerySchema
>;
export type ProjectArtifactReferenceListQuery = z.output<
  typeof projectArtifactReferenceListQuerySchema
>;
export type ArtifactReferenceListResponse = z.infer<
  typeof artifactReferenceListResponseSchema
>;
export type ExportArtifactReference = z.infer<
  typeof exportArtifactReferenceSchema
>;
