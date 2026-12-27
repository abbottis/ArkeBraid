import { describe, expect, it } from 'vitest';
import { projectExportBundleSchema } from './portability.js';
import {
  templateDocumentByteLength,
  templateDocumentByteLimit,
  templateDocumentSchema,
  templateListQuerySchema,
  validateTemplateDocument,
  type TemplateDocument,
} from './templates.js';

const instant = '2026-11-16T17:00:00.000Z';

const taskInput = () => ({
  format: 'arkebraid.template',
  schema_version: 1,
  kind: 'task',
  name: 'Weekly release',
  description: 'Release checklist',
  labels: [{ key: 'release', name: 'Release', color: 'blue', description: '' }],
  nodes: [
    { key: 'root', title: 'Release train', labels: ['release'] },
    {
      key: 'verify',
      title: 'Verify',
      parent: 'root',
      position: 0,
      due_date: '2026-12-31',
    },
    {
      key: 'ship',
      title: 'Ship',
      parent: 'root',
      position: 1,
      pull_enabled: true,
    },
  ],
  dependencies: [{ prerequisite: 'verify', dependent: 'ship' }],
  external_edges: [{ node: 'ship', direction: 'dependent' }],
});

const projectInput = () => ({
  format: 'arkebraid.template',
  schema_version: 1,
  kind: 'project',
  name: 'Onboarding template',
  project: { name: 'New project', description: 'Planned project' },
  nodes: [
    { key: 'setup', title: 'Setup' },
    { key: 'invite', title: 'Invite team' },
  ],
});

const parse = (input: unknown): TemplateDocument =>
  templateDocumentSchema.parse(input);

const validTask = (): TemplateDocument => parse(taskInput());

const legacyProject = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Plan',
  description: '',
  objective: '',
  working_rules: '',
  status: 'active',
  repo_url: null,
  repo_default_branch: null,
  repo_monorepo_dir: null,
  created_at: instant,
  updated_at: instant,
};

const legacyV1 = () => ({
  format: 'arkebraid.project.export',
  schema_version: 1,
  exported_at: instant,
  project: legacyProject,
  participants: [],
  labels: [],
  ideas: [],
  tasks: [],
  dependencies: [],
  external_dependencies: [],
  manual_blockers: [],
  task_completions: [],
  questions: [],
  answer_revisions: [],
  question_events: [],
  task_progress: [],
  comments: [],
});

const legacyV6 = () => ({
  ...legacyV1(),
  schema_version: 6,
  decisions: [],
  decision_revisions: [],
  decision_revision_links: [],
  decision_events: [],
  artifact_references: [],
  task_submissions: [],
  task_evidence: [],
  review_policies: [],
  review_requests: [],
  review_decisions: [],
  recurrence_series: [],
  recurrence_series_revisions: [],
  recurrence_occurrences: [],
});

describe('portable template schema', () => {
  it('parses a task template and fills the planned defaults', () => {
    const document = validTask();
    expect(document.kind).toBe('task');
    expect(document.format).toBe('arkebraid.template');
    expect(document.schema_version).toBe(1);

    const root = document.nodes.find((node) => node.key === 'root');
    expect(root?.description).toBe('');
    expect(root?.acceptance_criteria).toBe('');
    expect(root?.priority).toBe('normal');
    expect(root?.pull_enabled).toBe(false);
    expect(root?.due_date).toBeNull();
    expect(root?.position).toBe(0);
    expect(root?.parent).toBeNull();

    const verify = document.nodes.find((node) => node.key === 'verify');
    expect(verify?.due_date).toBe('2026-12-31');
    expect(verify?.parent).toBe('root');
    expect(verify?.position).toBe(0);

    expect(document.labels[0]?.description).toBe('');
    expect(validateTemplateDocument(document)).toEqual({ ok: true });
  });

  it('parses a project template as a forest with planned project metadata', () => {
    const document = parse(projectInput());
    expect(document.kind).toBe('project');
    if (document.kind !== 'project') {
      throw new Error('expected a project template');
    }
    expect(document.project).toEqual({
      name: 'New project',
      description: 'Planned project',
      objective: '',
      working_rules: '',
    });
    expect(document.nodes).toHaveLength(2);
    expect(validateTemplateDocument(document)).toEqual({ ok: true });
  });

  it('rejects unknown, identity and history fields', () => {
    const withAssignee = {
      ...taskInput(),
      nodes: [{ key: 'a', title: 'A', assignee_id: legacyProject.id }],
    };
    expect(templateDocumentSchema.safeParse(withAssignee).success).toBe(false);

    const withWorkspace = { ...taskInput(), workspace_id: legacyProject.id };
    expect(templateDocumentSchema.safeParse(withWorkspace).success).toBe(false);

    const withProjectId = { ...taskInput(), project_id: legacyProject.id };
    expect(templateDocumentSchema.safeParse(withProjectId).success).toBe(false);

    const withHistory = { ...taskInput(), history: [] };
    expect(templateDocumentSchema.safeParse(withHistory).success).toBe(false);

    const withDueAt = {
      ...taskInput(),
      nodes: [{ key: 'a', title: 'A', due_at: instant }],
    };
    expect(templateDocumentSchema.safeParse(withDueAt).success).toBe(false);

    const withOutsideEdge = {
      ...taskInput(),
      external_edges: [
        {
          node: 'root',
          direction: 'dependent',
          external_task_id: legacyProject.id,
        },
      ],
    };
    expect(templateDocumentSchema.safeParse(withOutsideEdge).success).toBe(
      false,
    );

    const withDependencyNote = {
      ...taskInput(),
      dependencies: [{ prerequisite: 'root', dependent: 'ship', note: 'x' }],
    };
    expect(templateDocumentSchema.safeParse(withDependencyNote).success).toBe(
      false,
    );
  });

  it('rejects unknown kinds and kind-specific shape violations', () => {
    expect(
      templateDocumentSchema.safeParse({ ...taskInput(), kind: 'workspace' })
        .success,
    ).toBe(false);
    expect(
      templateDocumentSchema.safeParse({
        ...taskInput(),
        kind: 'task',
        project: { name: 'nope' },
      }).success,
    ).toBe(false);
    expect(
      templateDocumentSchema.safeParse({
        ...projectInput(),
        project: undefined,
      }).success,
    ).toBe(false);
    expect(
      templateDocumentSchema.safeParse({ ...taskInput(), nodes: [] }).success,
    ).toBe(false);
  });

  it('keeps due dates date-only', () => {
    const withTime = {
      ...taskInput(),
      nodes: [{ key: 'a', title: 'A', due_date: '2026-12-31T00:00:00Z' }],
    };
    expect(templateDocumentSchema.safeParse(withTime).success).toBe(false);

    const withYearZero = {
      ...taskInput(),
      nodes: [{ key: 'a', title: 'A', due_date: '0000-01-01' }],
    };
    expect(templateDocumentSchema.safeParse(withYearZero).success).toBe(false);
  });

  it('rejects UUID-shaped and malformed local keys', () => {
    const uuidKey = {
      ...taskInput(),
      nodes: [{ key: legacyProject.id, title: 'A' }],
    };
    expect(templateDocumentSchema.safeParse(uuidKey).success).toBe(false);

    const uppercase = {
      ...taskInput(),
      nodes: [{ key: 'Root', title: 'A' }],
    };
    expect(templateDocumentSchema.safeParse(uppercase).success).toBe(false);

    const tooLong = {
      ...taskInput(),
      nodes: [{ key: `n${'x'.repeat(64)}`, title: 'A' }],
    };
    expect(templateDocumentSchema.safeParse(tooLong).success).toBe(false);
  });

  it('bounds nodes, dependency edges and document bytes', () => {
    const tooManyNodes = {
      ...taskInput(),
      nodes: Array.from({ length: 51 }, (_, index) => ({
        key: `n${index}`,
        title: `Node ${index}`,
      })),
    };
    expect(templateDocumentSchema.safeParse(tooManyNodes).success).toBe(false);

    const tooManyDependencies = {
      ...taskInput(),
      dependencies: Array.from({ length: 201 }, () => ({
        prerequisite: 'root',
        dependent: 'ship',
      })),
    };
    expect(templateDocumentSchema.safeParse(tooManyDependencies).success).toBe(
      false,
    );

    const oversized = {
      ...taskInput(),
      nodes: Array.from({ length: 30 }, (_, index) => ({
        key: `n${index}`,
        title: `Node ${index}`,
        description: 'x'.repeat(20_000),
        acceptance_criteria: 'x'.repeat(20_000),
      })),
    };
    const result = templateDocumentSchema.safeParse(oversized);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toContain('UTF-8 bytes');
    }
    expect(templateDocumentByteLimit).toBe(1_048_576);
  });

  it('reports the compact UTF-8 byte length of a document', () => {
    const document = validTask();
    expect(templateDocumentByteLength(document)).toBe(
      Buffer.byteLength(JSON.stringify(document), 'utf8'),
    );
  });
});

describe('template list bounds', () => {
  it('rejects cursors beyond the existing 1024-byte convention', () => {
    expect(templateListQuerySchema.safeParse({ limit: '20' }).success).toBe(
      true,
    );
    expect(
      templateListQuerySchema.safeParse({ cursor: 'a'.repeat(1_025) }).success,
    ).toBe(false);
  });
});

describe('pure template graph validation', () => {
  it('rejects duplicate node and label keys', () => {
    const duplicateNode = parse({
      ...taskInput(),
      nodes: [
        { key: 'a', title: 'A' },
        { key: 'a', title: 'B' },
      ],
    });
    expect(validateTemplateDocument(duplicateNode)).toEqual({
      ok: false,
      reason: 'duplicate node key: a',
    });

    const duplicateLabel = parse({
      ...taskInput(),
      labels: [
        { key: 'l', name: 'One', color: 'blue' },
        { key: 'l', name: 'Two', color: 'red' },
      ],
    });
    expect(validateTemplateDocument(duplicateLabel)).toEqual({
      ok: false,
      reason: 'duplicate label key: l',
    });
  });

  it('rejects orphan parent, dependency and label references', () => {
    const orphanParent = parse({
      ...taskInput(),
      nodes: [{ key: 'a', title: 'A', parent: 'ghost' }],
    });
    expect(validateTemplateDocument(orphanParent)).toEqual({
      ok: false,
      reason: 'node a references unknown parent ghost',
    });

    const orphanDependency = parse({
      ...taskInput(),
      dependencies: [{ prerequisite: 'ghost', dependent: 'ship' }],
    });
    expect(validateTemplateDocument(orphanDependency)).toEqual({
      ok: false,
      reason: 'dependency references unknown prerequisite ghost',
    });

    const orphanLabel = parse({
      ...taskInput(),
      nodes: [{ key: 'a', title: 'A', labels: ['ghost'] }],
    });
    expect(validateTemplateDocument(orphanLabel)).toEqual({
      ok: false,
      reason: 'node a references unknown label ghost',
    });
  });

  it('rejects repeated node labels and duplicate or self edges', () => {
    const repeatedLabel = parse({
      ...taskInput(),
      nodes: [{ key: 'a', title: 'A', labels: ['release', 'release'] }],
    });
    expect(validateTemplateDocument(repeatedLabel)).toEqual({
      ok: false,
      reason: 'node a repeats label release',
    });

    const duplicateDependency = parse({
      ...taskInput(),
      dependencies: [
        { prerequisite: 'verify', dependent: 'ship' },
        { prerequisite: 'verify', dependent: 'ship' },
      ],
    });
    expect(validateTemplateDocument(duplicateDependency)).toEqual({
      ok: false,
      reason: 'duplicate dependency edge verify -> ship',
    });

    const selfDependency = parse({
      ...taskInput(),
      dependencies: [{ prerequisite: 'ship', dependent: 'ship' }],
    });
    expect(validateTemplateDocument(selfDependency)).toEqual({
      ok: false,
      reason: 'node ship cannot depend on itself',
    });

    const selfParent = parse({
      ...taskInput(),
      nodes: [{ key: 'a', title: 'A', parent: 'a' }],
    });
    expect(validateTemplateDocument(selfParent)).toEqual({
      ok: false,
      reason: 'node a cannot be its own parent',
    });
  });

  it('rejects duplicate and orphan external-edge markers', () => {
    const duplicate = parse({
      ...taskInput(),
      external_edges: [
        { node: 'ship', direction: 'dependent' },
        { node: 'ship', direction: 'dependent' },
      ],
    });
    expect(validateTemplateDocument(duplicate)).toEqual({
      ok: false,
      reason: 'duplicate external edge from ship (dependent)',
    });

    const orphan = parse({
      ...taskInput(),
      external_edges: [{ node: 'ghost', direction: 'prerequisite' }],
    });
    expect(validateTemplateDocument(orphan)).toEqual({
      ok: false,
      reason: 'external edge references unknown local node ghost',
    });
  });

  it('requires exactly one root for a task template and allows a project forest', () => {
    const twoRoots = parse({
      ...taskInput(),
      nodes: [
        { key: 'a', title: 'A' },
        { key: 'b', title: 'B' },
      ],
      dependencies: [],
      external_edges: [],
    });
    expect(validateTemplateDocument(twoRoots)).toEqual({
      ok: false,
      reason: 'a task template needs exactly one root node, found 2',
    });

    const forest = parse({
      ...projectInput(),
      nodes: [
        { key: 'a', title: 'A' },
        { key: 'b', title: 'B' },
        { key: 'c', title: 'C', parent: 'a' },
      ],
    });
    expect(validateTemplateDocument(forest)).toEqual({ ok: true });
  });

  it('rejects a parent chain deeper than eight levels', () => {
    const chain = (length: number) =>
      Array.from({ length }, (_, index) => ({
        key: `n${index}`,
        title: `Node ${index}`,
        parent: index === 0 ? null : `n${index - 1}`,
      }));

    const chainDocument = (length: number) =>
      parse({
        ...taskInput(),
        nodes: chain(length),
        dependencies: [],
        external_edges: [],
      });

    const eight = chainDocument(8);
    expect(validateTemplateDocument(eight)).toEqual({ ok: true });

    const nine = chainDocument(9);
    expect(validateTemplateDocument(nine)).toEqual({
      ok: false,
      reason: 'node n8 is deeper than 8 levels',
    });
  });

  it('rejects a hierarchy cycle', () => {
    const document = parse({
      ...taskInput(),
      nodes: [
        { key: 'root', title: 'Root' },
        { key: 'a', title: 'A', parent: 'b' },
        { key: 'b', title: 'B', parent: 'a' },
      ],
      dependencies: [],
      external_edges: [],
    });
    expect(validateTemplateDocument(document)).toEqual({
      ok: false,
      reason: 'hierarchy cycle at a',
    });
  });

  it('rejects a child depending on its own parent as a combined wait cycle', () => {
    const document = parse({
      ...taskInput(),
      nodes: [
        { key: 'a', title: 'A' },
        { key: 'b', title: 'B', parent: 'a' },
      ],
      dependencies: [{ prerequisite: 'a', dependent: 'b' }],
      external_edges: [],
    });
    expect(validateTemplateDocument(document)).toEqual({
      ok: false,
      reason: 'wait cycle: a -> b -> a',
    });
  });

  it('allows an explicit parent dependency on its own child as aligned', () => {
    const document = parse({
      ...taskInput(),
      nodes: [
        { key: 'a', title: 'A' },
        { key: 'b', title: 'B', parent: 'a' },
      ],
      dependencies: [{ prerequisite: 'b', dependent: 'a' }],
      external_edges: [],
    });
    expect(validateTemplateDocument(document)).toEqual({ ok: true });
  });
});

describe('legacy project export selection', () => {
  it('still selects V1 and V6 project bundles unchanged', () => {
    const v1 = projectExportBundleSchema.parse(legacyV1());
    expect(v1.schema_version).toBe(1);

    const v6 = projectExportBundleSchema.parse(legacyV6());
    expect(v6.schema_version).toBe(6);
  });

  it('keeps the portable template document out of the project bundle union', () => {
    expect(projectExportBundleSchema.safeParse(taskInput()).success).toBe(
      false,
    );
    expect(projectExportBundleSchema.safeParse(projectInput()).success).toBe(
      false,
    );
  });
});
