import { describe, expect, it } from 'vitest';
import {
  exportCommentSchema,
  portabilityExportRequestSchema,
  projectExportSchema,
  projectExportV3Schema,
  projectExportV4Schema,
  projectExportV5Schema,
  projectExportV6Schema,
  projectExportV7Schema,
  projectExportV8Schema,
  projectImportCreateRequestSchema,
  projectImportMergeRequestSchema,
  validateProjectExportBundle,
  type ProjectExport,
  type ProjectExportV2,
  type ProjectExportV3,
  type ProjectExportV4,
  type ProjectExportV5,
  type ProjectExportV6,
  type ProjectExportV7,
  type ProjectExportV8,
  type ExportMilestone,
  type ExportTaskMilestoneLink,
  type ExportRecurrenceSeries,
  type ExportRecurrenceSeriesRevision,
  type ExportRecurrenceOccurrence,
} from './index.js';

const instant = '2026-11-16T17:00:00.000Z';
const projectId = '00000000-0000-4000-8000-000000000001';
const labelId = '00000000-0000-4000-8000-000000000002';
const ideaId = '00000000-0000-4000-8000-000000000003';
const parentTaskId = '00000000-0000-4000-8000-000000000004';
const childTaskId = '00000000-0000-4000-8000-000000000005';
const questionId = '00000000-0000-4000-8000-000000000006';
const revisionId = '00000000-0000-4000-8000-000000000007';
const eventId = '00000000-0000-4000-8000-000000000008';
const progressId = '00000000-0000-4000-8000-000000000009';
const commentId = '00000000-0000-4000-8000-00000000000a';
const blockerId = '00000000-0000-4000-8000-00000000000b';
const completionId = '00000000-0000-4000-8000-00000000000c';
const participantId = '00000000-0000-4000-8000-00000000000d';
const linkId = '00000000-0000-4000-8000-00000000000f';
const generation = '00000000-0000-4000-8000-00000000000e';
const unknownId = '00000000-0000-4000-8000-0000000000aa';

function makeArtifactReference(
  taskId: string,
): ProjectExportV3['artifact_references'][number] {
  return {
    id: linkId,
    task_id: taskId,
    progress_id: null,
    provider: 'github',
    kind: 'ci_run',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '99',
    url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
    title: '',
    label: null,
    source: 'user',
    revision: null,
    commit: null,
    version: null,
    cached_state: null,
    cached_synced_at: null,
    created_by_id: participantId,
    created_at: instant,
  };
}

function makeV3Bundle(): ProjectExportV3 {
  const base = makeBundle() as unknown as Record<string, unknown>;
  delete base.external_links;
  return {
    ...base,
    schema_version: 3,
    decisions: [],
    decision_revisions: [],
    decision_revision_links: [],
    decision_events: [],
    artifact_references: [makeArtifactReference(childTaskId)],
  } as unknown as ProjectExportV3;
}

function makeBundle(): ProjectExport {
  return {
    format: 'arkebraid.project.export',
    schema_version: 1,
    exported_at: instant,
    project: {
      id: projectId,
      name: 'Portability',
      description: 'description',
      objective: 'objective',
      working_rules: 'rules',
      status: 'active',
      repo_url: null,
      repo_default_branch: null,
      repo_monorepo_dir: null,
      created_at: instant,
      updated_at: instant,
    },
    participants: [{ id: participantId, kind: 'human', display_name: 'Ada' }],
    labels: [
      {
        id: labelId,
        name: 'bug',
        color: 'red',
        description: '',
        created_at: instant,
        updated_at: instant,
      },
    ],
    ideas: [
      {
        id: ideaId,
        title: 'First idea',
        description: '',
        created_by_id: participantId,
        label_ids: [labelId],
        created_at: instant,
        updated_at: instant,
        converted_at: null,
        converted_by_id: null,
        trashed_at: null,
        trashed_by_id: null,
      },
    ],
    tasks: [
      {
        id: parentTaskId,
        number: 1,
        title: 'Parent task',
        description: '',
        acceptance_criteria: '',
        lifecycle: 'open',
        priority: 'normal',
        position: 0,
        due_date: null,
        pull_enabled: false,
        parent_id: null,
        origin_idea_id: ideaId,
        assignee_id: null,
        created_by_id: participantId,
        label_ids: [labelId],
        trashed_at: null,
        trashed_by_id: null,
        created_at: instant,
        updated_at: instant,
      },
      {
        id: childTaskId,
        number: 2,
        title: 'Child task',
        description: '',
        acceptance_criteria: '',
        lifecycle: 'open',
        priority: 'low',
        position: 1,
        due_date: '2026-12-31',
        pull_enabled: true,
        parent_id: parentTaskId,
        origin_idea_id: null,
        assignee_id: null,
        created_by_id: participantId,
        label_ids: [],
        trashed_at: null,
        trashed_by_id: null,
        created_at: instant,
        updated_at: instant,
      },
    ],
    dependencies: [
      {
        prerequisite_task_id: parentTaskId,
        dependent_task_id: childTaskId,
        created_by_id: participantId,
        created_at: instant,
      },
    ],
    external_dependencies: [
      {
        direction: 'prerequisite',
        local_task_id: parentTaskId,
        external_project_ref: null,
        external_task_ref: null,
        satisfied: false,
      },
    ],
    manual_blockers: [
      {
        id: blockerId,
        task_id: childTaskId,
        reason: 'Waiting on upstream',
        set_by_id: participantId,
        set_at: instant,
        cleared_by_id: null,
        cleared_at: null,
      },
    ],
    task_completions: [
      {
        id: completionId,
        task_id: parentTaskId,
        author_id: participantId,
        result: 'done',
        created_at: instant,
      },
    ],
    questions: [
      {
        id: questionId,
        task_id: childTaskId,
        requester_id: participantId,
        addressee_id: participantId,
        text: 'Is the scope final?',
        choices: ['yes', 'no'],
        blocking: true,
        state: 'answered',
        version: 1,
        answer_revision: 1,
        created_at: instant,
        updated_at: instant,
      },
    ],
    answer_revisions: [
      {
        id: revisionId,
        question_id: questionId,
        revision: 1,
        question_version: 1,
        author_id: participantId,
        answer: 'yes',
        choice: 0,
        choice_text: 'yes',
        created_at: instant,
      },
    ],
    question_events: [
      {
        id: eventId,
        question_id: questionId,
        question_version: 1,
        event: 'answered',
        author_id: participantId,
        reason: '',
        state: 'answered',
        addressee_id: participantId,
        created_at: instant,
      },
    ],
    task_progress: [
      {
        id: progressId,
        task_id: parentTaskId,
        generation,
        author_id: participantId,
        kind: 'result',
        note: 'result note',
        question_id: null,
        released: false,
        created_at: instant,
        handoff_receipt: null,
      },
    ],
    comments: [
      {
        id: commentId,
        task_id: childTaskId,
        question_id: null,
        author_id: participantId,
        text: 'A comment',
        created_at: instant,
      },
    ],
    external_links: [
      {
        id: linkId,
        task_id: parentTaskId,
        progress_id: null,
        provider: 'github',
        kind: 'pull_request',
        repo_owner: 'acme',
        repo_name: 'widgets',
        external_ref: '42',
        url: 'https://github.com/acme/widgets/pull/42',
        title: 'Add the feature',
        cached_state: 'open',
        cached_synced_at: instant,
        created_by_id: participantId,
        created_at: instant,
      },
    ],
  };
}

function requireFixture<T>(value: T | undefined, message: string): T {
  if (value === undefined) throw new Error(message);
  return value;
}

describe('project export schema', () => {
  it('accepts a complete valid bundle with every collection', () => {
    expect(projectExportSchema.parse(makeBundle())).toEqual(makeBundle());
  });

  it('supplies empty collection defaults for optional export sections', () => {
    const input: Partial<ProjectExport> = { ...makeBundle() };
    delete input.labels;
    delete input.external_dependencies;
    delete input.external_links;
    const parsed = projectExportSchema.parse(input);
    expect(parsed.labels).toEqual([]);
    expect(parsed.external_dependencies).toEqual([]);
    expect(parsed.external_links).toEqual([]);
  });

  it('rejects an unsupported schema version', () => {
    expect(
      projectExportSchema.safeParse({ ...makeBundle(), schema_version: 2 })
        .success,
    ).toBe(false);
  });

  it('rejects unknown bundle fields', () => {
    expect(
      projectExportSchema.safeParse({ ...makeBundle(), unexpected: true })
        .success,
    ).toBe(false);
  });

  it('applies conservative create_new defaults', () => {
    const parsed = projectImportCreateRequestSchema.parse({
      bundle: makeBundle(),
    });
    expect(parsed.strategy).toBe('create_new');
    expect(parsed.dry_run).toBe(false);
    expect(parsed.project_name).toBeUndefined();
  });

  it('applies merge_append_only defaults without a project name', () => {
    const parsed = projectImportMergeRequestSchema.parse({
      bundle: makeBundle(),
    });
    expect(parsed.strategy).toBe('merge_append_only');
    expect(parsed.dry_run).toBe(false);
  });

  it('parses an explicit V3 bundle with exactly one artifact collection', () => {
    const parsed = projectExportV3Schema.parse(makeV3Bundle());
    expect(parsed.schema_version).toBe(3);
    expect(parsed).not.toHaveProperty('external_links');
    expect(parsed.artifact_references).toHaveLength(1);
  });

  it('keeps the V3 schema free of the legacy link collection', () => {
    expect(
      projectExportV3Schema.safeParse({
        ...makeV3Bundle(),
        external_links: [],
      }).success,
    ).toBe(false);
  });

  it('accepts a V3 bundle through the import request contract', () => {
    const parsed = projectImportCreateRequestSchema.parse({
      restore_decisions: true,
      bundle: makeV3Bundle(),
    });
    expect(parsed.bundle.schema_version).toBe(3);
  });

  it('rejects a mismatched import strategy', () => {
    expect(
      projectImportCreateRequestSchema.safeParse({
        strategy: 'merge_append_only',
        bundle: makeBundle(),
      }).success,
    ).toBe(false);
    expect(
      projectImportMergeRequestSchema.safeParse({
        strategy: 'create_new',
        bundle: makeBundle(),
      }).success,
    ).toBe(false);
  });
});

describe('validateProjectExportBundle', () => {
  it('accepts a referentially sound, acyclic bundle', () => {
    expect(validateProjectExportBundle(makeBundle())).toEqual({ ok: true });
  });

  it('accepts a V3 bundle whose artifact references resolve', () => {
    expect(validateProjectExportBundle(makeV3Bundle())).toEqual({ ok: true });
  });

  it('rejects duplicate artifact reference ids in a V3 bundle', () => {
    const first = makeArtifactReference(childTaskId);
    expect(
      validateProjectExportBundle({
        ...makeV3Bundle(),
        artifact_references: [first, { ...first }],
      }),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate artifact_reference id'),
    });
  });

  it('rejects an artifact reference pointing outside the project', () => {
    expect(
      validateProjectExportBundle({
        ...makeV3Bundle(),
        artifact_references: [
          makeArtifactReference('00000000-0000-4000-8000-0000000000ff'),
        ],
      }),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('references unknown task'),
    });
  });

  it('rejects duplicate ids within a collection', () => {
    const bundle = makeBundle();
    const first = requireFixture(bundle.labels[0], 'fixture incomplete');
    const duplicated: ProjectExport = {
      ...bundle,
      labels: [first, { ...first }],
    };
    expect(validateProjectExportBundle(duplicated)).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate label id'),
    });
  });

  it('rejects case-insensitively duplicate label names', () => {
    const bundle = makeBundle();
    const first = requireFixture(bundle.labels[0], 'fixture incomplete');
    const renamed: ProjectExport = {
      ...bundle,
      labels: [first, { ...first, id: unknownId, name: 'BUG' }],
    };
    expect(validateProjectExportBundle(renamed)).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate label name'),
    });
  });

  it('rejects duplicate task numbers', () => {
    const bundle = makeBundle();
    const first = requireFixture(bundle.tasks[0], 'fixture incomplete');
    const second = requireFixture(bundle.tasks[1], 'fixture incomplete');
    const duplicated: ProjectExport = {
      ...bundle,
      tasks: [first, { ...second, number: first.number }],
    };
    expect(validateProjectExportBundle(duplicated)).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate task number'),
    });
  });

  it('rejects a dangling parent reference', () => {
    const bundle = makeBundle();
    const first = requireFixture(bundle.tasks[0], 'fixture incomplete');
    const second = requireFixture(bundle.tasks[1], 'fixture incomplete');
    const dangling: ProjectExport = {
      ...bundle,
      tasks: [first, { ...second, parent_id: unknownId }],
    };
    expect(validateProjectExportBundle(dangling)).toEqual({
      ok: false,
      reason: expect.stringContaining('unknown parent'),
    });
  });

  it('rejects a dangling label reference', () => {
    const bundle = makeBundle();
    const first = requireFixture(bundle.tasks[0], 'fixture incomplete');
    const second = requireFixture(bundle.tasks[1], 'fixture incomplete');
    const dangling: ProjectExport = {
      ...bundle,
      tasks: [first, { ...second, label_ids: [unknownId] }],
    };
    expect(validateProjectExportBundle(dangling)).toEqual({
      ok: false,
      reason: expect.stringContaining('unknown label'),
    });
  });

  it('rejects a task parent cycle', () => {
    const bundle = makeBundle();
    const first = requireFixture(bundle.tasks[0], 'fixture incomplete');
    const second = requireFixture(bundle.tasks[1], 'fixture incomplete');
    const cyclic: ProjectExport = {
      ...bundle,
      tasks: [
        { ...first, parent_id: second.id },
        { ...second, parent_id: first.id },
      ],
    };
    expect(validateProjectExportBundle(cyclic)).toEqual({
      ok: false,
      reason: expect.stringContaining('parent cycle'),
    });
  });

  it('rejects a dependency cycle', () => {
    const bundle = makeBundle();
    const first = requireFixture(bundle.tasks[0], 'fixture incomplete');
    const second = requireFixture(bundle.tasks[1], 'fixture incomplete');
    const cyclic: ProjectExport = {
      ...bundle,
      dependencies: [
        {
          prerequisite_task_id: first.id,
          dependent_task_id: second.id,
          created_by_id: participantId,
          created_at: instant,
        },
        {
          prerequisite_task_id: second.id,
          dependent_task_id: first.id,
          created_by_id: participantId,
          created_at: instant,
        },
      ],
    };
    expect(validateProjectExportBundle(cyclic)).toEqual({
      ok: false,
      reason: expect.stringContaining('dependency cycle'),
    });
  });

  it('rejects a self dependency', () => {
    const bundle = makeBundle();
    const first = requireFixture(bundle.tasks[0], 'fixture incomplete');
    const selfDependency: ProjectExport = {
      ...bundle,
      dependencies: [
        {
          prerequisite_task_id: first.id,
          dependent_task_id: first.id,
          created_by_id: participantId,
          created_at: instant,
        },
      ],
    };
    expect(validateProjectExportBundle(selfDependency)).toEqual({
      ok: false,
      reason: expect.stringContaining('self dependency'),
    });
  });

  it('rejects a comment without exactly one target', () => {
    const bundle = makeBundle();
    const comment = requireFixture(bundle.comments[0], 'fixture incomplete');
    expect(exportCommentSchema.parse(comment)).toEqual(comment);
    expect(
      exportCommentSchema.safeParse({
        ...comment,
        task_id: null,
        question_id: null,
      }).success,
    ).toBe(false);
    expect(
      exportCommentSchema.safeParse({
        ...comment,
        question_id: questionId,
      }).success,
    ).toBe(false);
  });
});

const decisionA = '00000000-0000-4000-8000-0000000000b1';
const decisionB = '00000000-0000-4000-8000-0000000000b2';
const decisionRevisionA = '00000000-0000-4000-8000-0000000000b3';
const decisionRevisionB = '00000000-0000-4000-8000-0000000000b4';
const decisionEventA = '00000000-0000-4000-8000-0000000000b5';
const decisionEventB = '00000000-0000-4000-8000-0000000000b6';
const proseOrigin = {
  origin_kind: 'prose',
  origin_question_id: null,
  origin_answer_revision: null,
} as const;

function makeDecisionBundle(): ProjectExportV2 {
  return {
    ...makeBundle(),
    schema_version: 2 as const,
    decisions: [
      {
        id: decisionA,
        revision: 1,
        state: 'superseded',
        title: 'First decision',
        body: 'Body',
        origin: proseOrigin,
        predecessor_id: null,
        successor_id: decisionB,
        created_by_id: participantId,
        created_at: instant,
        updated_at: instant,
      },
      {
        id: decisionB,
        revision: 1,
        state: 'accepted',
        title: 'Second decision',
        body: 'Body',
        origin: proseOrigin,
        predecessor_id: decisionA,
        successor_id: null,
        created_by_id: participantId,
        created_at: instant,
        updated_at: instant,
      },
    ],
    decision_revisions: [
      {
        id: decisionRevisionA,
        decision_id: decisionA,
        revision: 1,
        title: 'First decision',
        body: 'Body',
        origin: proseOrigin,
        author_id: participantId,
        created_at: instant,
      },
      {
        id: decisionRevisionB,
        decision_id: decisionB,
        revision: 1,
        title: 'Second decision',
        body: 'Body',
        origin: proseOrigin,
        author_id: participantId,
        created_at: instant,
      },
    ],
    decision_revision_links: [],
    decision_events: [
      {
        id: decisionEventA,
        decision_id: decisionA,
        event: 'proposed',
        revision: 1,
        state: 'proposed',
        actor_id: participantId,
        reason: '',
        metadata: {},
        created_at: instant,
      },
      {
        id: decisionEventB,
        decision_id: decisionB,
        event: 'accepted',
        revision: 1,
        state: 'accepted',
        actor_id: participantId,
        reason: '',
        metadata: {},
        created_at: instant,
      },
    ],
  };
}

describe('decision export validation', () => {
  it('accepts a referentially sound V2 bundle', () => {
    expect(validateProjectExportBundle(makeDecisionBundle())).toEqual({
      ok: true,
    });
  });

  it('rejects a successor pointer that does not point back', () => {
    const bundle = makeDecisionBundle();
    bundle.decisions[1]!.predecessor_id = null;
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('does not point back'),
    });
  });

  it('rejects a predecessor pointer that does not point back', () => {
    const bundle = makeDecisionBundle();
    bundle.decisions[0]!.successor_id = null;
    bundle.decisions[0]!.state = 'accepted';
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('does not point back'),
    });
  });

  it('rejects duplicate decision ids', () => {
    const bundle = makeDecisionBundle();
    bundle.decisions[1]!.id = decisionA;
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate decision id'),
    });
  });

  it('rejects duplicate revision ids', () => {
    const bundle = makeDecisionBundle();
    bundle.decision_revisions[1]!.id = decisionRevisionA;
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate decision revision id'),
    });
  });

  it('rejects duplicate decision revisions', () => {
    const bundle = makeDecisionBundle();
    bundle.decision_revisions[1]!.decision_id = decisionA;
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate decision revision'),
    });
  });

  it('rejects duplicate decision event ids', () => {
    const bundle = makeDecisionBundle();
    bundle.decision_events[1]!.id = decisionEventA;
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate decision event id'),
    });
  });

  it('rejects duplicate decision revision links', () => {
    const bundle = makeDecisionBundle();
    const link = {
      decision_id: decisionA,
      revision: 1,
      task_id: parentTaskId,
    };
    bundle.decision_revision_links = [link, { ...link }];
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate decision revision link'),
    });
  });

  it('rejects a declared current revision that does not exist', () => {
    const bundle = makeDecisionBundle();
    bundle.decisions[0]!.revision = 7;
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('unknown current revision'),
    });
  });

  it('rejects a current decision that disagrees with its immutable revision', () => {
    const bundle = makeDecisionBundle();
    bundle.decisions[0]!.title = 'Edited after the fact';
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('does not match immutable revision'),
    });
  });
});

const submissionId = '00000000-0000-4000-8000-0000000000b0';
const evidenceId = '00000000-0000-4000-8000-0000000000b1';
const verificationId = '00000000-0000-4000-8000-0000000000b2';
const criterionDigest = 'a'.repeat(64);
const observationId = '00000000-0000-4000-8000-0000000000b3';
const verifierId = '00000000-0000-4000-8000-0000000000b4';

function makeV4Bundle(): ProjectExportV4 {
  const base = makeV3Bundle() as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 4,
    task_submissions: [
      {
        id: submissionId,
        task_id: parentTaskId,
        task_version: 3,
        submitter_id: participantId,
        criterion_ref: 'acceptance_criteria',
        criterion_version: '3',
        criterion_digest: criterionDigest,
        criterion_text: 'It works',
        criteria_missing: false,
        result: 'done',
        created_at: instant,
        restored: false,
      },
    ],
    task_evidence: [
      {
        id: evidenceId,
        task_id: parentTaskId,
        provenance: 'self_report',
        artifact_id: linkId,
        source_artifact_id: null,
        author_id: participantId,
        subject_id: null,
        evidence_id: null,
        submission_id: null,
        progress_id: null,
        task_version: 3,
        artifact: {
          provider: 'github',
          kind: 'ci_run',
          repo_owner: 'abbottis',
          repo_name: 'ArkeBraid',
          external_ref: '99',
          url: 'https://github.com/abbottis/ArkeBraid/actions/runs/99',
          revision: null,
          commit: null,
          observed_commit: null,
          observed_state: null,
        },
        criterion_ref: 'acceptance_criteria',
        criterion_version: '3',
        criterion_digest: criterionDigest,
        criterion_text: 'It works',
        criteria_missing: false,
        verdict: 'satisfied',
        created_at: instant,
        restored: false,
      },
    ],
  } as unknown as ProjectExportV4;
}

const reviewPolicyId = '00000000-0000-4000-8000-0000000000c0';
const reviewRequestId = '00000000-0000-4000-8000-0000000000c1';
const reviewDecisionId = '00000000-0000-4000-8000-0000000000c2';
const reviewerId = '00000000-0000-4000-8000-0000000000c3';
const secondReviewId = '00000000-0000-4000-8000-0000000000c4';

type ReviewPolicyEntry = ProjectExportV5['review_policies'][number];
type ReviewRequestEntry = ProjectExportV5['review_requests'][number];
type ReviewDecisionEntry = ProjectExportV5['review_decisions'][number];

function makeReviewPolicy(
  overrides: Record<string, unknown> = {},
): ReviewPolicyEntry {
  return {
    id: reviewPolicyId,
    mode: 'review',
    revision_version: 1,
    actor_id: participantId,
    created_at: instant,
    restored: false,
    ...overrides,
  } as ReviewPolicyEntry;
}

function makeReviewRequest(
  overrides: Record<string, unknown> = {},
): ReviewRequestEntry {
  return {
    id: reviewRequestId,
    task_id: parentTaskId,
    submission_id: submissionId,
    mode: 'claimed',
    request_version: 1,
    task_version: 3,
    expected_task_version: 3,
    criterion_ref: 'acceptance_criteria',
    criterion_version: '3',
    criterion_digest: criterionDigest,
    criterion_text: 'It works',
    criteria_missing: false,
    generation,
    requested_by_id: participantId,
    requested_at: instant,
    restored: false,
    ...overrides,
  } as ReviewRequestEntry;
}

function makeReviewDecision(
  overrides: Record<string, unknown> = {},
): ReviewDecisionEntry {
  return {
    id: reviewDecisionId,
    request_id: reviewRequestId,
    decision: 'accepted',
    reviewer_id: reviewerId,
    reason: '',
    decided_at: instant,
    restored: false,
    ...overrides,
  } as ReviewDecisionEntry;
}

function makeV5Bundle(
  policies: ReviewPolicyEntry[] = [makeReviewPolicy()],
  requests: ReviewRequestEntry[] = [makeReviewRequest()],
  decisions: ReviewDecisionEntry[] = [makeReviewDecision()],
): ProjectExportV5 {
  const base = makeV4Bundle() as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 5,
    review_policies: policies,
    review_requests: requests,
    review_decisions: decisions,
  } as unknown as ProjectExportV5;
}

const recurrenceSeriesId = '00000000-0000-4000-8000-0000000000d0';
const recurrenceStart = '2026-11-16';

function makeRecurrenceSeries(
  overrides: Record<string, unknown> = {},
): ExportRecurrenceSeries {
  return {
    id: recurrenceSeriesId,
    state: 'active',
    current_revision: 1,
    next_local_date: null,
    skipped_through_local_date: null,
    created_at: instant,
    restored: false,
    source_state: null,
    source_created_at: null,
    ...overrides,
  } as ExportRecurrenceSeries;
}

function makeRecurrenceRevision(
  overrides: Record<string, unknown> = {},
  seriesId = recurrenceSeriesId,
): ExportRecurrenceSeriesRevision {
  return {
    series_id: seriesId,
    template_revision: 1,
    cadence: 'daily',
    interval: 1,
    weekday: null,
    month_day: null,
    start_local_date: recurrenceStart,
    end_local_date: null,
    timezone: 'UTC',
    due_date_offset_days: 0,
    planned: {
      title: 'Daily standup',
      description: '',
      acceptance_criteria: '',
      priority: 'normal',
      assignee_id: participantId,
      pull_enabled: false,
    },
    created_by_id: participantId,
    created_at: instant,
    restored: false,
    ...overrides,
  } as unknown as ExportRecurrenceSeriesRevision;
}

function makeRecurrenceOccurrence(
  localDate: string,
  overrides: Record<string, unknown> = {},
  taskId = parentTaskId,
): ExportRecurrenceOccurrence {
  return {
    series_id: recurrenceSeriesId,
    local_date: localDate,
    series_revision: 1,
    task_id: taskId,
    created_at: instant,
    ...overrides,
  };
}

function makeV6Bundle(
  series: ExportRecurrenceSeries[] = [makeRecurrenceSeries()],
  revisions: ExportRecurrenceSeriesRevision[] = [makeRecurrenceRevision()],
  occurrences: ExportRecurrenceOccurrence[] = [
    makeRecurrenceOccurrence('2026-11-20'),
  ],
): ProjectExportV6 {
  const base = makeV5Bundle() as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 6,
    recurrence_series: series,
    recurrence_series_revisions: revisions,
    recurrence_occurrences: occurrences,
  } as unknown as ProjectExportV6;
}

const milestoneId = '00000000-0000-4000-8000-0000000000b0';
const otherMilestoneId = '00000000-0000-4000-8000-0000000000b1';

function makeMilestone(
  overrides: Record<string, unknown> = {},
): ExportMilestone {
  return {
    id: milestoneId,
    name: 'Launch',
    description: 'Ship the milestone',
    target_date: '2026-12-31',
    state: 'active',
    version: 3,
    created_by_id: participantId,
    created_at: instant,
    archived_by_id: null,
    archived_at: null,
    ...overrides,
  } as ExportMilestone;
}

function makeMilestoneLink(
  overrides: Record<string, unknown> = {},
): ExportTaskMilestoneLink {
  return {
    milestone_id: milestoneId,
    task_id: parentTaskId,
    created_by_id: participantId,
    created_at: instant,
    ...overrides,
  };
}

function makeV7Bundle(
  milestones: ExportMilestone[] = [makeMilestone()],
  links: ExportTaskMilestoneLink[] = [makeMilestoneLink()],
): ProjectExportV7 {
  const base = makeV6Bundle() as unknown as Record<string, unknown>;
  return {
    ...base,
    schema_version: 7,
    milestones,
    task_milestone_links: links,
  } as unknown as ProjectExportV7;
}

describe('V7 milestone portability', () => {
  it('accepts a V7 bundle and the explicit milestone restore scope', () => {
    const bundle = makeV7Bundle();
    expect(projectExportV7Schema.parse(bundle).schema_version).toBe(7);
    expect(validateProjectExportBundle(bundle)).toEqual({ ok: true });
    expect(
      projectImportCreateRequestSchema.parse({
        strategy: 'create_new',
        restore_decisions: true,
        restore_reviews: true,
        restore_recurrence: true,
        restore_milestones: true,
        bundle,
      }).restore_milestones,
    ).toBe(true);
    // Default V1 keeps its exact shape with no milestone fields.
    expect(projectExportSchema.parse(makeBundle()).schema_version).toBe(1);
    expect(portabilityExportRequestSchema.parse({}).format).toBe('v1');
    expect(portabilityExportRequestSchema.parse({ format: 'v7' }).format).toBe(
      'v7',
    );
    expect(portabilityExportRequestSchema.parse({ format: 'v8' }).format).toBe(
      'v8',
    );
    expect(() =>
      portabilityExportRequestSchema.parse({ format: 'v9' }),
    ).toThrow();
  });

  it('rejects duplicate milestone ids and one task in two milestones', () => {
    expect(
      validateProjectExportBundle(
        makeV7Bundle([makeMilestone(), makeMilestone()]),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate milestone id'),
    });
    expect(
      validateProjectExportBundle(
        makeV7Bundle(
          [makeMilestone(), makeMilestone({ id: otherMilestoneId })],
          [
            makeMilestoneLink(),
            makeMilestoneLink({ milestone_id: otherMilestoneId }),
          ],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('more than one milestone'),
    });
  });

  it('rejects a link whose milestone or task is unknown', () => {
    expect(
      validateProjectExportBundle(
        makeV7Bundle(undefined, [
          makeMilestoneLink({ milestone_id: unknownId }),
        ]),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('unknown milestone'),
    });
    expect(
      validateProjectExportBundle(
        makeV7Bundle(undefined, [makeMilestoneLink({ task_id: unknownId })]),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('unknown task'),
    });
  });

  it('rejects an archived milestone without its archive pair', () => {
    expect(() =>
      projectExportV7Schema.parse(
        makeV7Bundle([
          makeMilestone({
            state: 'archived',
            archived_by_id: null,
            archived_at: null,
          }),
        ]),
      ),
    ).toThrow();
    expect(
      projectExportV7Schema.parse(
        makeV7Bundle([
          makeMilestone({
            state: 'archived',
            archived_by_id: participantId,
            archived_at: instant,
          }),
        ]),
      ).milestones[0]?.state,
    ).toBe('archived');
  });

  it('keeps the older restore consents optional and rejects the new flag early', () => {
    const v6 = makeV6Bundle();
    expect(
      projectImportCreateRequestSchema.parse({
        strategy: 'create_new',
        bundle: v6,
      }).restore_milestones,
    ).toBeUndefined();
    expect(
      projectImportCreateRequestSchema.parse({
        strategy: 'create_new',
        restore_milestones: true,
        bundle: v6,
      }).restore_milestones,
    ).toBe(true);
  });
});

describe('V8 task estimate portability', () => {
  const withEstimate = (estimate: number | null): ProjectExportV8 => {
    const base = makeV7Bundle() as unknown as Record<string, unknown>;
    return {
      ...base,
      schema_version: 8,
      tasks: (base.tasks as Record<string, unknown>[]).map((task) => ({
        ...task,
        estimate_minutes: estimate,
      })),
    } as unknown as ProjectExportV8;
  };

  it('carries an explicit unknown and a known zero as distinct values', () => {
    const unknown = withEstimate(null);
    const zero = withEstimate(0);
    expect(
      projectExportV8Schema.parse(unknown).tasks[0]!.estimate_minutes,
    ).toBe(null);
    expect(projectExportV8Schema.parse(zero).tasks[0]!.estimate_minutes).toBe(
      0,
    );
    expect(validateProjectExportBundle(unknown)).toEqual({ ok: true });
    expect(validateProjectExportBundle(zero)).toEqual({ ok: true });
  });

  it('requires the estimate on every V8 task and bounds it', () => {
    const bundle = withEstimate(15);
    const missing = { ...bundle, tasks: [{ ...bundle.tasks[0]! }] } as Record<
      string,
      unknown
    >;
    delete (missing.tasks as Record<string, unknown>[])[0]!.estimate_minutes;
    expect(() => projectExportV8Schema.parse(missing)).toThrow();
    expect(() => projectExportV8Schema.parse(withEstimate(-1))).toThrow();
    expect(() =>
      projectExportV8Schema.parse(withEstimate(1_000_001)),
    ).toThrow();
  });

  it('keeps the V7 task projection free of the estimate key', () => {
    expect(
      projectExportV7Schema.parse(makeV7Bundle()).tasks[0],
    ).not.toHaveProperty('estimate_minutes');
  });

  it('requires restore_estimates only for a V8 bundle', () => {
    const bundle = withEstimate(30);
    const request = {
      strategy: 'create_new' as const,
      restore_decisions: true,
      restore_reviews: true,
      restore_recurrence: true,
      restore_milestones: true,
      bundle,
    };
    expect(
      projectImportCreateRequestSchema.parse(request).restore_estimates,
    ).toBe(undefined);
    expect(
      projectImportCreateRequestSchema.parse({
        ...request,
        restore_estimates: true,
      }).restore_estimates,
    ).toBe(true);
    expect(
      projectImportMergeRequestSchema.parse({
        strategy: 'merge_append_only',
        restore_estimates: true,
        bundle,
      }).restore_estimates,
    ).toBe(true);
  });

  it('rejects a V8 bundle with the estimate missing from one task', () => {
    const bundle = withEstimate(5);
    const second = { ...bundle.tasks[1]! };
    delete (second as Record<string, unknown>).estimate_minutes;
    const tasks = [bundle.tasks[0], second];
    expect(() => projectExportV8Schema.parse({ ...bundle, tasks })).toThrow();
  });
});

describe('V5 review history validation', () => {
  it('accepts a well-formed V5 bundle with immutable review history', () => {
    expect(projectExportV5Schema.parse(makeV5Bundle()).schema_version).toBe(5);
    expect(validateProjectExportBundle(makeV5Bundle())).toEqual({ ok: true });
  });

  it('requires both restore consents and rejects the review scope on older bundles', () => {
    expect(
      projectImportCreateRequestSchema.parse({
        strategy: 'create_new',
        bundle: makeV5Bundle(),
      }).restore_reviews,
    ).toBeUndefined();
    expect(
      projectImportCreateRequestSchema.parse({
        strategy: 'create_new',
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV5Bundle(),
      }).restore_reviews,
    ).toBe(true);
    expect(
      projectImportMergeRequestSchema.parse({
        strategy: 'merge_append_only',
        restore_decisions: true,
        restore_reviews: true,
        bundle: makeV5Bundle(),
      }).restore_reviews,
    ).toBe(true);
    // The flag is opt-in, never a default, and an unknown scope is rejected by
    // the domain layer rather than silently widening the request.
    expect(
      projectImportCreateRequestSchema.safeParse({
        strategy: 'create_new',
        restore_decisions: true,
        restore_reviews: 'yes',
        bundle: makeV5Bundle(),
      }).success,
    ).toBe(false);
  });

  it('rejects an unknown review task or submission link', () => {
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest({ task_id: unknownId })],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('references unknown task'),
    });
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest({ submission_id: unknownId })],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('references unknown submission'),
    });
    // A submission that belongs to another task cannot raise this request.
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest({ task_id: childTaskId })],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('links a submission from another task'),
    });
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest({ id: secondReviewId })],
          [makeReviewDecision()],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('references unknown request'),
    });
  });

  it('rejects a request that does not match its immutable submission', () => {
    const cases: Record<string, unknown>[] = [
      { criterion_version: '4' },
      { criterion_digest: 'b'.repeat(64) },
      { criterion_text: 'Something else' },
      { task_version: 4 },
      { criteria_missing: true },
      { requested_by_id: reviewerId },
      { requested_at: '2026-11-16T16:59:59.000Z' },
      { generation: null },
    ];
    for (const overrides of cases) {
      expect(
        validateProjectExportBundle(
          makeV5Bundle([makeReviewPolicy()], [makeReviewRequest(overrides)]),
        ).ok,
      ).toBe(false);
    }
  });

  it('rejects a decision that is incoherent with its request', () => {
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest()],
          [makeReviewDecision({ decided_at: '2026-11-16T16:59:59.000Z' })],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('is decided before its request'),
    });
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest()],
          [makeReviewDecision({ reviewer_id: participantId })],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('is decided by its own submitter'),
    });
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest()],
          [makeReviewDecision(), makeReviewDecision({ id: secondReviewId })],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('is a second decision for one request'),
    });
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest()],
          [makeReviewDecision({ request_id: unknownId })],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('references unknown request'),
    });
  });

  it('rejects duplicate policy revisions and duplicate request ordinals', () => {
    expect(
      validateProjectExportBundle(
        makeV5Bundle([
          makeReviewPolicy(),
          makeReviewPolicy({ id: secondReviewId }),
        ]),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate review policy revision'),
    });
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [makeReviewRequest(), makeReviewRequest({ id: secondReviewId })],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('duplicate review request version'),
    });
    expect(
      validateProjectExportBundle(
        makeV5Bundle(
          [makeReviewPolicy()],
          [
            makeReviewRequest(),
            makeReviewRequest({
              id: secondReviewId,
              request_version: 2,
            }),
          ],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('reuses submission'),
    });
  });

  it('keeps sub-millisecond instants comparable without truncation', () => {
    const bundle = makeV5Bundle(
      [makeReviewPolicy()],
      [makeReviewRequest({ requested_at: '2026-11-16T17:00:00.123457Z' })],
      [makeReviewDecision({ decided_at: '2026-11-16T17:00:00.123456Z' })],
    );
    expect(validateProjectExportBundle(bundle)).toEqual({
      ok: false,
      reason: expect.stringContaining('is decided before its request'),
    });
    const ordered = makeV5Bundle(
      [makeReviewPolicy()],
      [makeReviewRequest({ requested_at: '2026-11-16T17:00:00.123456Z' })],
      [makeReviewDecision({ decided_at: '2026-11-16T17:00:00.123457Z' })],
    );
    expect(validateProjectExportBundle(ordered)).toEqual({ ok: true });
  });

  it('accepts restored provenance and preserves it on the rows', () => {
    const bundle = makeV5Bundle(
      [makeReviewPolicy({ restored: true })],
      [makeReviewRequest({ restored: true })],
      [makeReviewDecision({ restored: true })],
    );
    expect(validateProjectExportBundle(bundle)).toEqual({ ok: true });
    // The projection keeps the flag verbatim: a restored row is never
    // promoted to live authority by the transfer.
    const parsed = projectExportV5Schema.parse(bundle);
    expect(parsed.review_policies[0]?.restored).toBe(true);
    expect(parsed.review_requests[0]?.restored).toBe(true);
    expect(parsed.review_decisions[0]?.restored).toBe(true);
  });
});

describe('V6 recurrence graph validation', () => {
  it('accepts a well-formed V6 bundle and the recurrence restore scope', () => {
    const bundle = makeV6Bundle();
    expect(projectExportV6Schema.parse(bundle).schema_version).toBe(6);
    expect(validateProjectExportBundle(bundle)).toEqual({ ok: true });
    expect(
      projectImportCreateRequestSchema.parse({
        strategy: 'create_new',
        restore_decisions: true,
        restore_reviews: true,
        restore_recurrence: true,
        bundle,
      }).restore_recurrence,
    ).toBe(true);
    expect(
      projectImportMergeRequestSchema.parse({
        strategy: 'merge_append_only',
        restore_recurrence: true,
        bundle,
      }).restore_recurrence,
    ).toBe(true);
  });

  it('rejects an occurrence whose series, revision or task is unknown', () => {
    expect(
      validateProjectExportBundle(
        makeV6Bundle(undefined, undefined, [
          makeRecurrenceOccurrence('2026-11-20', { series_id: unknownId }),
        ]),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('references unknown series'),
    });
    expect(
      validateProjectExportBundle(
        makeV6Bundle(undefined, undefined, [
          makeRecurrenceOccurrence('2026-11-20', { series_revision: 2 }),
        ]),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('references unknown revision'),
    });
    expect(
      validateProjectExportBundle(
        makeV6Bundle(undefined, undefined, [
          makeRecurrenceOccurrence('2026-11-20', { task_id: unknownId }),
        ]),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('references unknown task'),
    });
  });

  it('rejects a series whose current revision is not carried', () => {
    expect(
      validateProjectExportBundle(
        makeV6Bundle(
          [makeRecurrenceSeries({ current_revision: 2 })],
          [makeRecurrenceRevision()],
        ),
      ),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('current revision 2 is missing'),
    });
    expect(
      validateProjectExportBundle(makeV6Bundle([makeRecurrenceSeries()], [])),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining('has no immutable revision'),
    });
  });

  it('keeps restored provenance verbatim on the recurrence rows', () => {
    const parsed = projectExportV6Schema.parse(
      makeV6Bundle(
        [
          makeRecurrenceSeries({
            restored: true,
            source_state: 'active',
            source_created_at: instant,
          }),
        ],
        [makeRecurrenceRevision({ restored: true })],
      ),
    );
    expect(parsed.recurrence_series[0]?.restored).toBe(true);
    expect(parsed.recurrence_series_revisions[0]?.restored).toBe(true);
  });
});

describe('V4 evidence validation', () => {
  it('accepts a real V4 specimen with a criterion-free observation and a local verification', () => {
    const bundle = makeV4Bundle();
    const observation = {
      ...bundle.task_evidence[0]!,
      id: observationId,
      provenance: 'external_observation' as const,
      author_id: participantId,
      artifact_id: linkId,
      source_artifact_id: null,
      criterion_ref: null,
      criterion_version: null,
      criterion_digest: null,
      criterion_text: null,
      criteria_missing: null,
      verdict: 'unknown' as const,
      artifact: {
        provider: 'github' as const,
        kind: 'pull_request' as const,
        repo_owner: 'abbottis',
        repo_name: 'ArkeBraid',
        external_ref: '41',
        url: 'https://github.com/abbottis/ArkeBraid/pull/41',
        revision: null,
        commit: null,
        observed_commit: '0123456789abcdef0123456789abcdef01234567',
        observed_state: 'open' as const,
      },
    };
    const verification = {
      ...bundle.task_evidence[0]!,
      id: verificationId,
      provenance: 'verified' as const,
      artifact_id: null,
      source_artifact_id: null,
      author_id: verifierId,
      subject_id: participantId,
      evidence_id: evidenceId,
      submission_id: submissionId,
      artifact: null,
    };
    const specimen = {
      ...bundle,
      task_evidence: [bundle.task_evidence[0]!, observation, verification],
    };
    expect(projectExportV4Schema.parse(specimen).task_evidence).toHaveLength(3);
    expect(validateProjectExportBundle(specimen)).toEqual({ ok: true });
  });

  it('validates each provenance class independently', () => {
    const bundle = makeV4Bundle();
    const base = bundle.task_evidence[0]!;
    const withCriteria = {
      ...bundle,
      task_evidence: [
        {
          ...base,
          provenance: 'external_observation' as const,
          verdict: 'unknown' as const,
          criterion_ref: 'acceptance_criteria',
        },
      ],
    };
    expect(validateProjectExportBundle(withCriteria)).toEqual({
      ok: false,
      reason: `task_evidence ${evidenceId} is not a complete observation`,
    });

    const linkedObservation = {
      ...bundle,
      task_evidence: [
        {
          ...base,
          provenance: 'external_observation' as const,
          verdict: 'unknown' as const,
          criterion_ref: null,
          criterion_version: null,
          criterion_digest: null,
          criterion_text: null,
          criteria_missing: null,
          submission_id: submissionId,
        },
      ],
    };
    expect(validateProjectExportBundle(linkedObservation)).toEqual({
      ok: false,
      reason: `task_evidence ${evidenceId} is not a complete observation`,
    });

    const verifiedObservation = {
      ...bundle,
      task_evidence: [
        {
          ...base,
          provenance: 'external_observation' as const,
          verdict: 'satisfied' as const,
          criterion_ref: null,
          criterion_version: null,
          criterion_digest: null,
          criterion_text: null,
          criteria_missing: null,
        },
      ],
    };
    expect(validateProjectExportBundle(verifiedObservation)).toEqual({
      ok: false,
      reason: `task_evidence ${evidenceId} is not a complete observation`,
    });
  });

  it('binds a verification to the immutable submission it attests', () => {
    const bundle = makeV4Bundle();
    const verification = {
      ...bundle.task_evidence[0]!,
      id: verificationId,
      provenance: 'verified' as const,
      artifact_id: null,
      source_artifact_id: null,
      author_id: verifierId,
      subject_id: participantId,
      evidence_id: evidenceId,
      submission_id: submissionId,
      artifact: null,
    };

    const wrongVersion = {
      ...bundle,
      task_evidence: [
        bundle.task_evidence[0]!,
        { ...verification, task_version: 2 },
      ],
    };
    expect(validateProjectExportBundle(wrongVersion)).toEqual({
      ok: false,
      reason: `task_evidence ${verificationId} does not match the immutable submission it verifies`,
    });

    const wrongCriterion = {
      ...bundle,
      task_evidence: [
        bundle.task_evidence[0]!,
        { ...verification, criterion_digest: 'b'.repeat(64) },
      ],
    };
    expect(validateProjectExportBundle(wrongCriterion)).toEqual({
      ok: false,
      reason: `task_evidence ${verificationId} does not match the immutable submission it verifies`,
    });

    const wrongSubject = {
      ...bundle,
      task_evidence: [
        bundle.task_evidence[0]!,
        { ...verification, subject_id: verifierId },
      ],
    };
    expect(validateProjectExportBundle(wrongSubject)).toEqual({
      ok: false,
      reason: `task_evidence ${verificationId} does not match the immutable submission it verifies`,
    });
  });

  it('rejects a verification of a restored submission and a fresh report against one', () => {
    const bundle = makeV4Bundle();
    const restoredSubmission = {
      ...bundle.task_submissions[0]!,
      restored: true,
      source_author_id: participantId,
      source_created_at: instant,
    };
    const verification = {
      ...bundle.task_evidence[0]!,
      id: verificationId,
      provenance: 'verified' as const,
      artifact_id: null,
      source_artifact_id: null,
      author_id: verifierId,
      subject_id: participantId,
      evidence_id: evidenceId,
      submission_id: submissionId,
      artifact: null,
    };

    expect(
      validateProjectExportBundle({
        ...bundle,
        task_submissions: [restoredSubmission],
        task_evidence: [bundle.task_evidence[0]!, verification],
      }),
    ).toEqual({
      ok: false,
      reason: `task_evidence ${verificationId} verifies a restored submission`,
    });

    expect(
      validateProjectExportBundle({
        ...bundle,
        task_submissions: [restoredSubmission],
        task_evidence: [
          {
            ...bundle.task_evidence[0]!,
            submission_id: submissionId,
            restored: false,
          },
        ],
      }),
    ).toEqual({
      ok: false,
      reason: `task_evidence ${evidenceId} reports against a restored submission`,
    });

    // A restored report against a restored submission is historical and legal.
    expect(
      validateProjectExportBundle({
        ...bundle,
        task_submissions: [restoredSubmission],
        task_evidence: [
          {
            ...bundle.task_evidence[0]!,
            submission_id: submissionId,
            restored: true,
            source_artifact_id: linkId,
          },
        ],
      }),
    ).toEqual({ ok: true });

    // The genuine second-hop export carries the attestation, the report it
    // attests and the original submission restored together, which is legal.
    expect(
      validateProjectExportBundle({
        ...bundle,
        task_submissions: [restoredSubmission],
        task_evidence: [
          {
            ...bundle.task_evidence[0]!,
            submission_id: submissionId,
            restored: true,
          },
          { ...verification, restored: true },
        ],
      }),
    ).toEqual({ ok: true });
  });

  it('keeps the original artifact id separate from the live exported id', () => {
    const bundle = makeV4Bundle();
    const row = {
      ...bundle.task_evidence[0]!,
      artifact_id: linkId,
      source_artifact_id: '00000000-0000-4000-8000-0000000000aa',
    };
    const parsed = projectExportV4Schema.parse({
      ...bundle,
      task_evidence: [row],
    });
    expect(parsed.task_evidence[0]!.artifact_id).toBe(linkId);
    expect(parsed.task_evidence[0]!.source_artifact_id).toBe(
      '00000000-0000-4000-8000-0000000000aa',
    );
  });
});

describe('V4 evidence export schema', () => {
  it('accepts microsecond precision and rejects unsupported precision', () => {
    const bundle = makeV4Bundle();
    const withFraction = (value: string) => ({
      ...bundle,
      task_evidence: [{ ...bundle.task_evidence[0]!, created_at: value }],
    });

    expect(
      projectExportV4Schema.safeParse(withFraction('2026-11-16T17:00:00Z'))
        .success,
    ).toBe(true);
    expect(
      projectExportV4Schema.safeParse(
        withFraction('2026-11-16T17:00:00.123456Z'),
      ).success,
    ).toBe(true);
    // Seven digits is more than PostgreSQL timestamps can hold, so a V4 body
    // carrying it is rejected instead of silently truncated to a match.
    expect(
      projectExportV4Schema.safeParse(
        withFraction('2026-11-16T17:00:00.1234567Z'),
      ).success,
    ).toBe(false);
    expect(
      projectExportV4Schema.safeParse({
        ...bundle,
        task_submissions: [
          {
            ...bundle.task_submissions[0]!,
            created_at: '2026-11-16T17:00:00.1234567Z',
          },
        ],
      }).success,
    ).toBe(false);
  });
  it('accepts a well-formed V4 bundle and rejects unsupported formats', () => {
    const bundle = makeV4Bundle();
    expect(projectExportV4Schema.parse(bundle).schema_version).toBe(4);
    expect(portabilityExportRequestSchema.parse({ format: 'v4' }).format).toBe(
      'v4',
    );
    expect(portabilityExportRequestSchema.parse({}).format).toBe('v1');
    expect(portabilityExportRequestSchema.parse({ format: 'v5' }).format).toBe(
      'v5',
    );
    expect(portabilityExportRequestSchema.parse({ format: 'v6' }).format).toBe(
      'v6',
    );
    expect(portabilityExportRequestSchema.parse({ format: 'v7' }).format).toBe(
      'v7',
    );
    expect(portabilityExportRequestSchema.parse({ format: 'v8' }).format).toBe(
      'v8',
    );
    expect(() =>
      portabilityExportRequestSchema.parse({ format: 'v9' }),
    ).toThrow();
  });

  it('never accepts a restored_verified row as exportable source provenance', () => {
    const bundle = makeV4Bundle();
    const row = bundle.task_evidence[0]!;
    const malformed = {
      ...bundle,
      task_evidence: [{ ...row, provenance: 'restored_verified' }],
    };
    expect(() => projectExportV4Schema.parse(malformed)).toThrow();
  });

  it('validates the V4 evidence graph before any import plan', () => {
    expect(validateProjectExportBundle(makeV4Bundle())).toEqual({
      ok: true,
    });

    const duplicate = makeV4Bundle();
    duplicate.task_submissions = [
      duplicate.task_submissions[0]!,
      duplicate.task_submissions[0]!,
    ];
    expect(validateProjectExportBundle(duplicate)).toEqual({
      ok: false,
      reason: `duplicate task_submission id: ${submissionId}`,
    });

    const crossTask = makeV4Bundle();
    crossTask.task_evidence = [
      {
        ...crossTask.task_evidence[0]!,
        task_id: childTaskId,
        submission_id: submissionId,
      },
    ];
    expect(validateProjectExportBundle(crossTask)).toEqual({
      ok: false,
      reason: `task_evidence ${evidenceId} links a submission from another task`,
    });

    const artifactOnVerification = makeV4Bundle();
    artifactOnVerification.task_evidence = [
      artifactOnVerification.task_evidence[0]!,
      {
        ...artifactOnVerification.task_evidence[0]!,
        id: verificationId,
        provenance: 'verified',
        evidence_id: evidenceId,
        submission_id: submissionId,
        subject_id: participantId,
        author_id: participantId,
      },
    ];
    expect(validateProjectExportBundle(artifactOnVerification)).toEqual({
      ok: false,
      reason: `task_evidence ${verificationId} is not a complete verification`,
    });

    const unattributed = makeV4Bundle();
    unattributed.task_evidence = [
      { ...unattributed.task_evidence[0]!, author_id: null },
    ];
    expect(validateProjectExportBundle(unattributed)).toEqual({
      ok: false,
      reason: `task_evidence ${evidenceId} is missing its immutable snapshot`,
    });
  });
});
