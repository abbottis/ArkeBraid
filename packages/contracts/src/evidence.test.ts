import { describe, expect, it } from 'vitest';
import {
  evidenceArtifactSnapshotSchema,
  evidenceProvenanceSchema,
  evidenceSourceProvenanceSchema,
  evidenceVerdictSchema,
  taskEvidenceContextPageSchema,
  taskEvidenceCreateSchema,
  taskEvidenceListQuerySchema,
  taskEvidenceObservationCreateSchema,
  taskEvidenceSchema,
  taskEvidenceVerificationCreateSchema,
  taskSubmissionCreateSchema,
  taskSubmissionSchema,
} from './index.js';

const instant = '2026-12-16T00:00:00.000Z';
const digest = 'a'.repeat(64);
const artifactId = '00000000-0000-4000-8000-000000000009';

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

  it('accepts a literal at-sign in a generic path but rejects raw userinfo', () => {
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        httpsSnapshot({ url: 'https://example.test/reports/@draft' }),
      ).success,
    ).toBe(true);
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        httpsSnapshot({ url: 'https://user@example.test/spec' }),
      ).success,
    ).toBe(false);
  });

  it('keeps provider-grounded observation separate from authored metadata', () => {
    const commit = '0123456789abcdef0123456789abcdef01234567';
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        githubSnapshot({ observed_commit: commit }),
      ).success,
    ).toBe(true);
    expect(
      evidenceArtifactSnapshotSchema.parse(githubSnapshot()).observed_commit,
    ).toBeNull();
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        githubSnapshot({ observed_commit: 'abc1234' }),
      ).success,
    ).toBe(false);
    expect(
      evidenceArtifactSnapshotSchema.safeParse(
        httpsSnapshot({ observed_commit: commit }),
      ).success,
    ).toBe(false);
  });
});

describe('evidence provenance and verdict', () => {
  it('separates self-report, observation, verified and restored provenance', () => {
    expect(evidenceProvenanceSchema.options).toEqual([
      'self_report',
      'external_observation',
      'verified',
      'restored_verified',
    ]);
    // A restored attestation must never be exported as its own source class.
    expect(evidenceSourceProvenanceSchema.options).toEqual([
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
  it('accepts only the reporter result annotation', () => {
    expect(
      taskSubmissionCreateSchema.safeParse({ result: 'done' }).success,
    ).toBe(true);
  });

  it('rejects caller-supplied criterion identity or digest', () => {
    expect(
      taskSubmissionCreateSchema.safeParse({
        result: 'done',
        criterion_ref: 'acceptance-1',
        criterion_version: '1',
        criterion_digest: digest,
      }).success,
    ).toBe(false);
  });

  it('bounds the result', () => {
    expect(
      taskSubmissionCreateSchema.safeParse({ result: 'x'.repeat(20001) })
        .success,
    ).toBe(false);
  });
});

describe('taskEvidenceCreateSchema', () => {
  const valid = {
    artifact_id: artifactId,
    verdict: 'satisfied',
  };

  it('defaults optional progress and submission linkage to null', () => {
    const parsed = taskEvidenceCreateSchema.parse(valid);
    expect(parsed.progress_id).toBeNull();
    expect(parsed.submission_id).toBeNull();
  });

  it('requires an exact scoped artifact id and never a reporter snapshot', () => {
    expect(
      taskEvidenceCreateSchema.safeParse({ ...valid, artifact_id: 'nope' })
        .success,
    ).toBe(false);
    expect(
      taskEvidenceCreateSchema.safeParse({
        ...valid,
        artifact: githubSnapshot(),
      }).success,
    ).toBe(false);
    expect(
      taskEvidenceCreateSchema.safeParse({
        ...valid,
        artifact_id: undefined,
      }).success,
    ).toBe(false);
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
  it('parses a self-report row with a canonical artifact snapshot', () => {
    expect(
      taskEvidenceSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        workspace_id: '00000000-0000-4000-8000-000000000002',
        project_id: '00000000-0000-4000-8000-000000000003',
        task_id: '00000000-0000-4000-8000-000000000004',
        provenance: 'self_report',
        artifact_id: artifactId,
        author_id: '00000000-0000-4000-8000-000000000005',
        subject_id: null,
        evidence_id: null,
        submission_id: null,
        progress_id: null,
        task_version: 3,
        artifact: githubSnapshot(),
        criterion_ref: 'acceptance_criteria',
        criterion_version: '3',
        criterion_digest: digest,
        criterion_text: 'It works',
        criteria_missing: false,
        verdict: 'satisfied',
        restored: false,
        created_at: instant,
      }).success,
    ).toBe(true);
  });

  it('parses a verified row bound to an immutable submission', () => {
    expect(
      taskEvidenceSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        workspace_id: '00000000-0000-4000-8000-000000000002',
        project_id: '00000000-0000-4000-8000-000000000003',
        task_id: '00000000-0000-4000-8000-000000000004',
        provenance: 'verified',
        artifact_id: null,
        author_id: '00000000-0000-4000-8000-000000000005',
        subject_id: '00000000-0000-4000-8000-000000000006',
        evidence_id: '00000000-0000-4000-8000-000000000007',
        submission_id: '00000000-0000-4000-8000-000000000008',
        progress_id: null,
        task_version: 3,
        artifact: null,
        criterion_ref: 'acceptance_criteria',
        criterion_version: '3',
        criterion_digest: digest,
        criterion_text: 'It works',
        criteria_missing: false,
        verdict: 'satisfied',
        restored: false,
        created_at: instant,
      }).success,
    ).toBe(true);
  });
});

describe('taskSubmissionSchema', () => {
  it('parses a submission snapshot with server-derived criteria', () => {
    expect(
      taskSubmissionSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        workspace_id: '00000000-0000-4000-8000-000000000002',
        project_id: '00000000-0000-4000-8000-000000000003',
        task_id: '00000000-0000-4000-8000-000000000004',
        task_version: 5,
        submitter_id: '00000000-0000-4000-8000-000000000006',
        criterion_ref: 'acceptance_criteria',
        criterion_version: '5',
        criterion_digest: digest,
        criterion_text: 'It works',
        criteria_missing: false,
        result: 'done',
        restored: false,
        created_at: instant,
      }).success,
    ).toBe(true);
  });

  it('parses an explicitly missing criterion snapshot', () => {
    expect(
      taskSubmissionSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        workspace_id: '00000000-0000-4000-8000-000000000002',
        project_id: '00000000-0000-4000-8000-000000000003',
        task_id: '00000000-0000-4000-8000-000000000004',
        task_version: 5,
        submitter_id: '00000000-0000-4000-8000-000000000006',
        criterion_ref: 'acceptance_criteria',
        criterion_version: '5',
        criterion_digest: digest,
        criterion_text: '',
        criteria_missing: true,
        result: 'done',
        restored: false,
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

describe('taskEvidenceObservationCreateSchema', () => {
  it('requires an exact scoped reference selector only', () => {
    expect(
      taskEvidenceObservationCreateSchema.parse({ reference_id: artifactId }),
    ).toEqual({ reference_id: artifactId });
  });

  it('rejects caller-supplied source fields or a URL', () => {
    expect(
      taskEvidenceObservationCreateSchema.safeParse({
        reference_id: artifactId,
        url: 'https://github.com/abbottis/ArkeBraid/pull/7',
      }).success,
    ).toBe(false);
    expect(
      taskEvidenceObservationCreateSchema.safeParse({
        reference_id: artifactId,
        repo_owner: 'abbottis',
      }).success,
    ).toBe(false);
  });

  it('rejects a malformed reference selector', () => {
    expect(
      taskEvidenceObservationCreateSchema.safeParse({ reference_id: 'nope' })
        .success,
    ).toBe(false);
  });
});

describe('taskEvidenceContextPageSchema', () => {
  it('parses a bounded page with a continuation cursor', () => {
    const page = taskEvidenceContextPageSchema.parse({
      evidence: [],
      returned: 0,
      next_cursor: null,
    });
    expect(page.returned).toBe(0);
    expect(
      taskEvidenceContextPageSchema.safeParse({
        evidence: [],
        returned: 1,
        next_cursor: 'not a cursor',
      }).success,
    ).toBe(false);
  });

  it('bounds the page and the returned count', () => {
    expect(
      taskEvidenceContextPageSchema.safeParse({
        evidence: [],
        returned: 101,
        next_cursor: null,
      }).success,
    ).toBe(false);
  });

  it('carries joined task identity and never the criterion text', () => {
    const item = {
      id: '00000000-0000-4000-8000-000000000001',
      workspace_id: '00000000-0000-4000-8000-000000000002',
      project_id: '00000000-0000-4000-8000-000000000003',
      task_id: '00000000-0000-4000-8000-000000000004',
      provenance: 'self_report',
      artifact_id: artifactId,
      author_id: '00000000-0000-4000-8000-000000000005',
      subject_id: null,
      evidence_id: null,
      submission_id: null,
      progress_id: null,
      task_version: 3,
      artifact: githubSnapshot(),
      criterion_ref: 'acceptance_criteria',
      criterion_version: '3',
      criterion_digest: digest,
      criteria_missing: false,
      verdict: 'satisfied',
      restored: false,
      created_at: instant,
      task_number: 7,
      task_title: 'Fixture task',
    };
    expect(
      taskEvidenceContextPageSchema.safeParse({
        evidence: [item],
        returned: 1,
        next_cursor: null,
      }).success,
    ).toBe(true);
    expect(
      taskEvidenceContextPageSchema.safeParse({
        evidence: [{ ...item, criterion_text: 'It works' }],
        returned: 1,
        next_cursor: null,
      }).success,
    ).toBe(false);
    expect(
      taskEvidenceContextPageSchema.safeParse({
        evidence: [{ ...item, task_number: undefined }],
        returned: 1,
        next_cursor: null,
      }).success,
    ).toBe(false);
  });
});
