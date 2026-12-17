import { describe, expect, it } from 'vitest';
import {
  githubRepoNameSchema,
  githubRepoOwnerSchema,
  normalizeGitHubLinkInput,
  parseGitHubRepositoryFromUrl,
  taskExternalLinkCreateSchema,
  taskExternalLinkSchema,
  taskSchema,
} from './index.js';

const instant = '2026-11-16T17:00:00.000Z';
const workspaceId = '00000000-0000-4000-8000-000000000001';
const projectId = '00000000-0000-4000-8000-000000000002';
const taskId = '00000000-0000-4000-8000-000000000003';
const principalId = '00000000-0000-4000-8000-000000000004';
const linkId = '00000000-0000-4000-8000-000000000005';
const defaultRepoUrl = 'https://github.com/acme/widgets';

function makeLink() {
  return {
    id: linkId,
    workspace_id: workspaceId,
    project_id: projectId,
    task_id: taskId,
    progress_id: null,
    provider: 'github' as const,
    kind: 'pull_request' as const,
    repo_owner: 'acme',
    repo_name: 'widgets',
    external_ref: '42',
    url: 'https://github.com/acme/widgets/pull/42',
    title: 'Add the feature',
    cached_state: 'open' as const,
    cached_synced_at: instant,
    created_by_id: principalId,
    created_at: instant,
  };
}

describe('parseGitHubRepositoryFromUrl', () => {
  it('parses https, ssh and git repository URLs', () => {
    expect(parseGitHubRepositoryFromUrl(defaultRepoUrl)).toEqual({
      owner: 'acme',
      name: 'widgets',
    });
    expect(parseGitHubRepositoryFromUrl(`${defaultRepoUrl}.git`)).toEqual({
      owner: 'acme',
      name: 'widgets',
    });
    expect(
      parseGitHubRepositoryFromUrl('ssh://git@github.com/acme/widgets.git'),
    ).toEqual({ owner: 'acme', name: 'widgets' });
    expect(
      parseGitHubRepositoryFromUrl('git://github.com/acme/widgets.git'),
    ).toEqual({ owner: 'acme', name: 'widgets' });
  });

  it('rejects missing, foreign and malformed repositories', () => {
    expect(parseGitHubRepositoryFromUrl(null)).toBeNull();
    expect(parseGitHubRepositoryFromUrl('')).toBeNull();
    expect(
      parseGitHubRepositoryFromUrl('https://gitlab.com/acme/widgets'),
    ).toBeNull();
    expect(parseGitHubRepositoryFromUrl('https://github.com/acme')).toBeNull();
    expect(
      parseGitHubRepositoryFromUrl('https://github.com/-acme/widgets'),
    ).toBeNull();
    expect(
      parseGitHubRepositoryFromUrl('https://github.com/acme/..'),
    ).toBeNull();
  });
});

describe('normalizeGitHubLinkInput', () => {
  it('normalizes pull request URLs including extra path segments', () => {
    expect(
      normalizeGitHubLinkInput(
        'https://github.com/acme/widgets/pull/42/files',
        null,
      ),
    ).toEqual({
      kind: 'pull_request',
      repo_owner: 'acme',
      repo_name: 'widgets',
      external_ref: '42',
      url: 'https://github.com/acme/widgets/pull/42',
    });
  });

  it('normalizes commit URLs to a lowercase SHA', () => {
    const sha = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
    expect(
      normalizeGitHubLinkInput(
        `https://github.com/acme/widgets/commit/${sha}`,
        null,
      ),
    ).toEqual({
      kind: 'commit',
      repo_owner: 'acme',
      repo_name: 'widgets',
      external_ref: sha.toLowerCase(),
      url: `https://github.com/acme/widgets/commit/${sha.toLowerCase()}`,
    });
  });

  it('normalizes owner/repo#123 shorthand', () => {
    expect(normalizeGitHubLinkInput('acme/widgets#42', null)).toEqual({
      kind: 'pull_request',
      repo_owner: 'acme',
      repo_name: 'widgets',
      external_ref: '42',
      url: 'https://github.com/acme/widgets/pull/42',
    });
  });

  it('normalizes #123 and PR #123 against the default repository', () => {
    for (const ref of ['#123', 'PR #123', 'pr#123']) {
      expect(normalizeGitHubLinkInput(ref, defaultRepoUrl)).toEqual({
        kind: 'pull_request',
        repo_owner: 'acme',
        repo_name: 'widgets',
        external_ref: '123',
        url: 'https://github.com/acme/widgets/pull/123',
      });
    }
  });

  it('normalizes bare 7 and 40 character commit SHAs against the default repository', () => {
    expect(normalizeGitHubLinkInput('abc1234', defaultRepoUrl)).toEqual({
      kind: 'commit',
      repo_owner: 'acme',
      repo_name: 'widgets',
      external_ref: 'abc1234',
      url: 'https://github.com/acme/widgets/commit/abc1234',
    });
    const sha = 'ABCDEF0123456789ABCDEF0123456789ABCDEF01';
    expect(normalizeGitHubLinkInput(sha, defaultRepoUrl)).toEqual({
      kind: 'commit',
      repo_owner: 'acme',
      repo_name: 'widgets',
      external_ref: sha.toLowerCase(),
      url: `https://github.com/acme/widgets/commit/${sha.toLowerCase()}`,
    });
  });

  it('rejects non-GitHub, unsafe and unsupported references', () => {
    expect(
      normalizeGitHubLinkInput('http://github.com/acme/widgets/pull/42', null),
    ).toBeNull();
    expect(
      normalizeGitHubLinkInput('https://gitlab.com/acme/widgets/pull/42', null),
    ).toBeNull();
    expect(normalizeGitHubLinkInput('javascript:alert(1)', null)).toBeNull();
    expect(
      normalizeGitHubLinkInput('https://github.com/../widgets/pull/42', null),
    ).toBeNull();
    expect(
      normalizeGitHubLinkInput('https://github.com/acme/../pull/42', null),
    ).toBeNull();
    expect(normalizeGitHubLinkInput('   ', defaultRepoUrl)).toBeNull();
    expect(normalizeGitHubLinkInput('#123', null)).toBeNull();
    expect(normalizeGitHubLinkInput('abc1234', null)).toBeNull();
    expect(
      normalizeGitHubLinkInput('abc1234', 'https://gitlab.com/acme/widgets'),
    ).toBeNull();
  });
});

describe('taskExternalLinkSchema', () => {
  it('parses a complete external link', () => {
    expect(taskExternalLinkSchema.parse(makeLink())).toEqual(makeLink());
  });

  it('rejects unknown fields and invalid repository segments', () => {
    expect(
      taskExternalLinkSchema.safeParse({ ...makeLink(), unexpected: true })
        .success,
    ).toBe(false);
    expect(
      taskExternalLinkSchema.safeParse({
        ...makeLink(),
        repo_owner: '-acme',
      }).success,
    ).toBe(false);
    expect(
      taskExternalLinkSchema.safeParse({
        ...makeLink(),
        repo_name: 'bad name',
      }).success,
    ).toBe(false);
    expect(
      taskExternalLinkSchema.safeParse({
        ...makeLink(),
        url: 'https://x',
      }).success,
    ).toBe(false);
  });

  it('applies create defaults', () => {
    const parsed = taskExternalLinkCreateSchema.parse({
      ref: 'https://github.com/acme/widgets/pull/42',
    });
    expect(parsed.progress_id).toBeNull();
    expect(parsed.title).toBe('');
  });
});

describe('taskSchema external link count replay', () => {
  it('defaults external_link_count to zero for historical projections', () => {
    const parsed = taskSchema.parse({
      id: taskId,
      workspace_id: workspaceId,
      project_id: projectId,
      number: 1,
      title: 'Task',
      description: '',
      acceptance_criteria: '',
      lifecycle: 'open',
      assignee_id: null,
      assignee: null,
      pull_enabled: false,
      priority: 'normal',
      position: 0,
      due_date: null,
      version: 1,
      created_by_id: principalId,
      trashed_at: null,
      trashed_by_id: null,
      created_at: instant,
      updated_at: instant,
    });
    expect(parsed.external_link_count).toBe(0);
  });
});

describe('github repository segment schemas', () => {
  it('bound owner and name syntax', () => {
    expect(githubRepoOwnerSchema.safeParse('acme').success).toBe(true);
    expect(githubRepoOwnerSchema.safeParse('-acme').success).toBe(false);
    expect(githubRepoNameSchema.safeParse('widgets').success).toBe(true);
    expect(githubRepoNameSchema.safeParse('..').success).toBe(true);
  });
});
