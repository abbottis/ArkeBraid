import { describe, expect, it } from 'vitest';
import {
  exportCommentSchema,
  projectExportSchema,
  projectImportCreateRequestSchema,
  projectImportMergeRequestSchema,
  validateProjectExportBundle,
  type ProjectExport,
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
