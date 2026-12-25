import { describe, expect, it } from 'vitest';
import {
  evidenceArtifactSnapshotSchema,
  evidenceProvenanceSchema,
  evidenceVerdictSchema,
  taskEvidenceCreateSchema,
  taskEvidenceListQuerySchema,
  taskEvidenceSchema,
  taskEvidenceVerificationCreateSchema,
  taskSubmissionCreateSchema,
  taskSubmissionSchema,
} from './index.js';

const instant = '2026-12-16T00:00:00.000Z';
const digest = 'a'.repeat(64);

function githubSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    provider: 'github',
    kind: 'pull_request',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '7',
    url: 'https://github.com/abbottis/ArkeBraid/pull/7',
    revision: null,
    commit: null,
    observed_state: null,
    ...overrides,
  };
}

function httpsSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    provider: 'https',
    kind: 'document_url',
    repo_owner: null,
    repo_name: null,
    external_ref: null,
    url: 'https://example.test/spec',
    revision: null,
    commit: null,
    observed_state: null,
    ...overrides,
  };
}

describe('evidenceArtifactSnapshotSchema', () => {
  it('accepts a GitHub snapshot with repository identity', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(githubSnapshot()).success,
    ).toBe(true);
  });

  it('accepts a generic HTTPS snapshot without GitHub fields', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(httpsSnapshot()).success,
    ).toBe(true);
  });

  it('rejects a GitHub kind on the https provider', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        httpsSnapshot({ kind: 'pull_request' }),
      ).success,
    ).toBe(false);
  });

  it('rejects a GitHub snapshot without repository identity', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        githubSnapshot({ repo_owner: null }),
      ).success,
    ).toBe(false);
  });

  it('rejects a GitHub snapshot URL off github.com', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        githubSnapshot({
          url: 'https://gitlab.test/abbottis/ArkeBraid/pull/7',
        }),
      ).success,
    ).toBe(false);
  });

  it('rejects GitHub fields on a generic snapshot', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        httpsSnapshot({ repo_owner: 'abbottis' }),
      ).success,
    ).toBe(false);
  });

  it('rejects credentials in the URL and malformed commits', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        httpsSnapshot({ url: 'https://user:pw@example.test/spec' }),
      ).success,
    ).toBe(false);
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        githubSnapshot({ commit: 'not-a-commit' }),
      ).success,
    ).toBe(false);
  });

  it('rejects a URL with a query string on a generic snapshot', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        httpsSnapshot({ url: 'https://example.test/spec?version=3' }),
      ).success,
    ).toBe(false);
  });
});

describe('evidence provenance and verdict', () => {
  it('separates self-report, observation and verified provenance', () => {
    expect(evidenceProvenanceSchema.options).toEqual([
      'self_report',
      'external_observation',
      'verified',
    ]);
    expect(evidenceVerdictSchema.options).toEqual([
      'satisfied',
      'not_satisfied',
      'unknown',
    ]);
  });
});

describe('taskSubmissionCreateSchema', () => {
  const valid = {
    criterion_ref: 'acceptance-1',
    criterion_version: '1',
    criterion_digest: digest,
    result: 'done',
  };

  it('accepts bounded criteria and result', () => {
    expect(taskSubmissionCreateSchema.safeParse(valid).success).toBe(true);
  });

  it('bounds the criterion reference and version', () => {
    expect(
      taskSubmissionCreateSchema.safeParse({
        ...valid,
        criterion_ref: 'x'.repeat(121),
      }).success,
    ).toBe(false);
    expect(
      taskSubmissionCreateSchema.safeParse({
        ...valid,
        criterion_version: 'x'.repeat(65),
      }).success,
    ).toBe(false);
    expect(
      taskSubmissionCreateSchema.safeParse({ ...valid, criterion_ref: '  ' })
        .success,
    ).toBe(false);
  });

  it('requires a lowercase sha256 criterion digest', () => {
    expect(
      taskSubmissionCreateSchema.safeParse({
        ...valid,
        criterion_digest: 'A'.repeat(64),
      }).success,
    ).toBe(false);
  });

  it('bounds the result', () => {
    expect(
      taskSubmissionCreateSchema.safeParse({
        ...valid,
        result: 'x'.repeat(20001),
      }).success,
    ).toBe(false);
  });
});

describe('taskEvidenceCreateSchema', () => {
  const valid = {
    artifact: githubSnapshot(),
    criterion_ref: 'acceptance-1',
    criterion_version: '1',
    criterion_digest: digest,
    verdict: 'satisfied',
  };

  it('defaults optional progress and submission linkage to null', () => {
    const parsed = taskEvidenceCreateSchema.parse(valid);
    expect(parsed.progress_id).toBeNull();
    expect(parsed.submission_id).toBeNull();
  });

  it('keeps the verdict free to contradict an earlier observation', () => {
    expect(
      taskEvidenceCreateSchema.safeParse({ ...valid, verdict: 'not_satisfied' })
        .success,
    ).toBe(true);
  });
});

describe('taskEvidenceVerificationCreateSchema', () => {
  it('binds an evidence row and a submission row', () => {
    expect(
      taskEvidenceVerificationCreateSchema.safeParse({
        evidence_id: '00000000-0000-4000-8000-000000000001',
        submission_id: '00000000-0000-4000-8000-000000000002',
        verdict: 'satisfied',
      }).success,
    ).toBe(true);
  });
});

describe('taskEvidenceSchema', () => {
  it('parses a self-report row with an inline artifact snapshot', () => {
    expect(
      taskEvidenceSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        workspace_id: '00000000-0000-4000-8000-000000000002',
        project_id: '00000000-0000-4000-8000-000000000003',
        task_id: '00000000-0000-4000-8000-000000000004',
        provenance: 'self_report',
        author_id: '00000000-0000-4000-8000-000000000005',
        subject_id: null,
        evidence_id: null,
        submission_id: null,
        progress_id: null,
        task_version: 3,
        artifact: githubSnapshot(),
        criterion_ref: 'acceptance-1',
        criterion_version: '1',
        criterion_digest: digest,
        verdict: 'satisfied',
        created_at: instant,
      }).success,
    ).toBe(true);
  });

  it('parses a verified row without artifact or criterion fields', () => {
    expect(
      taskEvidenceSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        workspace_id: '00000000-0000-4000-8000-000000000002',
        project_id: '00000000-0000-4000-8000-000000000003',
        task_id: '00000000-0000-4000-8000-000000000004',
        provenance: 'verified',
        author_id: '00000000-0000-4000-8000-000000000005',
        subject_id: '00000000-0000-4000-8000-000000000006',
        evidence_id: '00000000-0000-4000-8000-000000000007',
        submission_id: '00000000-0000-4000-8000-000000000008',
        progress_id: null,
        task_version: 3,
        artifact: null,
        criterion_ref: null,
        criterion_version: null,
        criterion_digest: null,
        verdict: 'satisfied',
        created_at: instant,
      }).success,
    ).toBe(true);
  });
});

describe('taskSubmissionSchema', () => {
  it('parses a submission snapshot', () => {
    expect(
      taskSubmissionSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        workspace_id: '00000000-0000-4000-8000-000000000002',
        project_id: '00000000-0000-4000-8000-000000000003',
        task_id: '00000000-0000-4000-8000-000000000004',
        task_version: 5,
        submitter_id: '00000000-0000-4000-8000-000000000006',
        criterion_ref: 'acceptance-1',
        criterion_version: '1',
        criterion_digest: digest,
        result: 'done',
        created_at: instant,
      }).success,
    ).toBe(true);
  });
});

describe('taskEvidenceListQuerySchema', () => {
  it('defaults and bounds the limit', () => {
    expect(taskEvidenceListQuerySchema.parse({}).limit).toBe(20);
    expect(taskEvidenceListQuerySchema.parse({ limit: '5' }).limit).toBe(5);
    expect(taskEvidenceListQuerySchema.safeParse({ limit: 101 }).success).toBe(
      false,
    );
    expect(taskEvidenceListQuerySchema.safeParse({ limit: 0 }).success).toBe(
      false,
    );
  });
});
