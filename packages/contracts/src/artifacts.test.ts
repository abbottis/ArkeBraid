import { describe, expect, it } from 'vitest';
import {
  artifactReferenceCreateSchema,
  artifactReferenceSchema,
  isArtifactReferenceGitHubKind,
  isArtifactReferenceHttpsKind,
  normalizeGitHubArtifactLinkInput,
  normalizeHttpsArtifactUrl,
} from './index.js';

const instant = '2026-11-16T17:00:00.000Z';
const defaultRepo = 'https://github.com/abbottis/ArkeBraid';

function storedReference(overrides: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    workspace_id: '00000000-0000-4000-8000-000000000002',
    project_id: '00000000-0000-4000-8000-000000000003',
    task_id: '00000000-0000-4000-8000-000000000004',
    progress_id: null,
    provider: 'github',
    kind: 'pull_request',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '7',
    url: 'https://github.com/abbottis/ArkeBraid/pull/7',
    title: '',
    label: null,
    source: 'user',
    revision: null,
    commit: null,
    version: null,
    cached_state: null,
    cached_synced_at: null,
    created_by_id: '00000000-0000-4000-8000-000000000005',
    created_at: instant,
    ...overrides,
  };
}

describe('normalizeGitHubArtifactLinkInput', () => {
  it('reduces a pull request URL to its canonical repository identity', () => {
    expect(
      normalizeGitHubArtifactLinkInput(
        'https://github.com/abbottis/ArkeBraid/pull/7/files',
        defaultRepo,
      ),
    ).toEqual({
      kind: 'pull_request',
      repo_owner: 'abbottis',
      repo_name: 'ArkeBraid',
      external_ref: '7',
      url: 'https://github.com/abbottis/ArkeBraid/pull/7',
    });
  });

  it('normalizes a commit SHA URL', () => {
    const sha = '0123456789abcdef0123456789abcdef01234567';
    expect(
      normalizeGitHubArtifactLinkInput(
        `https://github.com/abbottis/ArkeBraid/commit/${sha}`,
        defaultRepo,
      ),
    ).toMatchObject({ kind: 'commit', external_ref: sha });
  });

  it('normalizes a CI run URL', () => {
    expect(
      normalizeGitHubArtifactLinkInput(
        'https://github.com/abbottis/ArkeBraid/actions/runs/99',
        defaultRepo,
      ),
    ).toEqual({
      kind: 'ci_run',
      repo_owner: 'abbottis',
      repo_name: 'ArkeBraid',
      external_ref: '99',
      url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
    });
  });

  it('accepts the owner/name#number shorthand and a bare SHA', () => {
    expect(normalizeGitHubArtifactLinkInput('abbottis/ArkeBraid#7', null)).toMatchObject({
      kind: 'pull_request',
      external_ref: '7',
    });
    expect(
      normalizeGitHubArtifactLinkInput(
        '0123456789abcdef0123456789abcdef01234567',
        defaultRepo,
      ),
    ).toMatchObject({ kind: 'commit' });
  });

  it('rejects foreign hosts, credentials and ambiguous input', () => {
    expect(
      normalizeGitHubArtifactLinkInput(
        'https://gitlab.com/abbottis/ArkeBraid/pull/7',
        defaultRepo,
      ),
    ).toBeNull();
    expect(
      normalizeGitHubArtifactLinkInput(
        'https://user:pass@github.com/abbottis/ArkeBraid/pull/7',
        defaultRepo,
      ),
    ).toBeNull();
    expect(normalizeGitHubArtifactLinkInput('#7', null)).toBeNull();
  });
});

describe('normalizeHttpsArtifactUrl', () => {
  it('strips fragments but preserves an informative query', () => {
    expect(
      normalizeHttpsArtifactUrl(
        'https://example.com/spec?page=2#fragment',
        'document_url',
      ),
    ).toBe('https://example.com/spec?page=2');
  });

  it('rejects query strings and fragments for generic references', () => {
    expect(
      normalizeHttpsArtifactUrl('https://example.com/a?x=1', 'generic_reference'),
    ).toBeNull();
    expect(
      normalizeHttpsArtifactUrl('https://example.com/a#b', 'generic_reference'),
    ).toBeNull();
  });

  it('rejects non-HTTPS values and embedded credentials', () => {
    expect(normalizeHttpsArtifactUrl('http://example.com/a', 'report_url')).toBeNull();
    expect(
      normalizeHttpsArtifactUrl(
        'https://user:pass@example.com/a',
        'document_url',
      ),
    ).toBeNull();
  });
});

describe('artifact reference contracts', () => {
  it('classifies GitHub and HTTPS kinds', () => {
    expect(isArtifactReferenceGitHubKind('ci_run')).toBe(true);
    expect(isArtifactReferenceGitHubKind('document_url')).toBe(false);
    expect(isArtifactReferenceHttpsKind('document_url')).toBe(true);
    expect(isArtifactReferenceHttpsKind('pull_request')).toBe(false);
  });

  it('requires a ref or url for GitHub kinds and only url for HTTPS kinds', () => {
    expect(
      artifactReferenceCreateSchema.safeParse({ kind: 'ci_run' }).success,
    ).toBe(false);
    expect(
      artifactReferenceCreateSchema.safeParse({
        kind: 'document_url',
        url: 'https://example.com/report',
      }).success,
    ).toBe(true);
    expect(
      artifactReferenceCreateSchema.safeParse({
        kind: 'document_url',
        url: 'https://example.com/report',
        ref: 'abbottis/ArkeBraid#7',
      }).success,
    ).toBe(false);
  });

  it('applies server-side defaults without inventing metadata', () => {
    const parsed = artifactReferenceCreateSchema.parse({
      kind: 'report_url',
      url: 'https://example.com/report',
    });
    expect(parsed.source).toBe('user');
    expect(parsed.progress_id).toBeNull();
    expect(parsed.label).toBeNull();
    expect(parsed.revision).toBeNull();
    expect(parsed.commit).toBeNull();
    expect(parsed.version).toBeNull();
  });

  it('stores full-fidelity GitHub references', () => {
    expect(artifactReferenceSchema.safeParse(storedReference()).success).toBe(true);
    expect(
      artifactReferenceSchema.safeParse(
        storedReference({ commit: 'abc1234', label: 'CI', version: 'v1' }),
      ).success,
    ).toBe(true);
  });

  it('rejects a GitHub provider carrying an HTTPS-only kind', () => {
    expect(
      artifactReferenceSchema.safeParse(
        storedReference({ kind: 'document_url', repo_owner: null, repo_name: null, external_ref: null }),
      ).success,
    ).toBe(false);
  });

  it('rejects an invalid immutable commit shape', () => {
    expect(
      artifactReferenceSchema.safeParse(storedReference({ commit: 'xyz' })).success,
    ).toBe(false);
  });
});
