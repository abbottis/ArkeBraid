import { z } from 'zod';
import { authoredNameSchema, authoredTextSchema } from './core.js';
import {
  labelColorSchema,
  labelDescriptionSchema,
  labelNameSchema,
} from './labels.js';

/**
 * Portable, reusable work template (`arkebraid.template`, schema version 1).
 *
 * A template is deliberately separate from the project interchange bundle
 * (`arkebraid.project.export`, V1–V6). A bundle is a source snapshot that
 * carries identifiers, history and attribution; a template is an inert,
 * portable plan that a caller applies inside one project. It therefore
 * carries no task, project, workspace or principal UUIDs, no timestamps, no
 * history, no actual ownership and no authority. The only identifiers are
 * source-relative local node and label keys that the caller remaps when
 * applying the template.
 *
 * Cross-project dependencies cannot travel as identifiers. A local node may
 * instead carry a redacted external-edge marker naming only its own key and
 * the direction of the outside edge, so a consumer can warn without learning
 * which outside object the edge pointed at.
 *
 * Templates preserve only planned, reusable content: titles, descriptions,
 * acceptance criteria, priority, optional pull intent, date-only due dates,
 * source-relative sibling order, local label metadata and, for a project
 * template, the planned project's own metadata. Governance and readiness
 * policy, settings, bindings and evidence sources are intentionally absent.
 */

export const templateFormat = 'arkebraid.template';
export const templateSchemaVersion = 1;
export const templateNodeLimit = 50;
export const templateDepthLimit = 8;
export const templateDependencyLimit = 200;
export const templateLabelLimit = 20;
export const templateNodeLabelLimit = 20;
export const templateExternalEdgeLimit = 200;
export const templateDocumentByteLimit = 1_048_576;

const localKeyPattern = /^[a-z0-9][a-z0-9._-]{0,63}$/u;
const uuidKeyPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * A source-relative local key. Keys are 1–64 lowercase letters, digits, `.`,
 * `_` or `-`, and are never UUID-shaped: a portable document cannot smuggle a
 * database identifier into a node or label position.
 */
const localKeySchema = (kind: string) =>
  z
    .string()
    .regex(
      localKeyPattern,
      `A local ${kind} key uses 1–64 lowercase letters, digits, '.', '_' or '-'.`,
    )
    .refine(
      (value) => !uuidKeyPattern.test(value),
      `A local ${kind} key is source-relative, never a UUID identifier.`,
    );

export const templateNodeKeySchema = localKeySchema('node');
export const templateLabelKeySchema = localKeySchema('label');

export const templatePrioritySchema = z.enum([
  'low',
  'normal',
  'high',
  'urgent',
]);

/** A date-only calendar day; templates never carry an instant or a time zone. */
export const templateDueDateSchema = z.iso
  .date()
  .regex(/^(?!0000-)/, 'A calendar date has no year zero and no time.');

export const templateLabelSchema = z.strictObject({
  key: templateLabelKeySchema,
  name: labelNameSchema,
  color: labelColorSchema,
  description: labelDescriptionSchema.default(''),
});

/**
 * One planned task in a template. `parent` is a same-template node key, never
 * a task UUID; `position` is the source-relative sibling order; `labels` are
 * same-template label keys.
 */
export const templateTaskNodeSchema = z.strictObject({
  key: templateNodeKeySchema,
  title: authoredNameSchema,
  description: authoredTextSchema(20_000).default(''),
  acceptance_criteria: authoredTextSchema(20_000).default(''),
  priority: templatePrioritySchema.default('normal'),
  pull_enabled: z.boolean().default(false),
  due_date: templateDueDateSchema.nullable().default(null),
  position: z.number().int().min(0).max(2_147_483_647).default(0),
  parent: templateNodeKeySchema.nullable().default(null),
  labels: z
    .array(templateLabelKeySchema)
    .max(templateNodeLabelLimit)
    .default([]),
});

export const templateDependencySchema = z.strictObject({
  prerequisite: templateNodeKeySchema,
  dependent: templateNodeKeySchema,
});

export const templateExternalEdgeSchema = z.strictObject({
  node: templateNodeKeySchema,
  direction: z.enum(['prerequisite', 'dependent']),
});

/** Planned project metadata only: no policy, settings, bindings or sources. */
export const templateProjectPlanSchema = z.strictObject({
  name: authoredNameSchema,
  description: authoredTextSchema(20_000).default(''),
  objective: authoredTextSchema(20_000).default(''),
  working_rules: authoredTextSchema(20_000).default(''),
});

const templateCommonShape = {
  format: z.literal(templateFormat),
  schema_version: z.literal(templateSchemaVersion),
  name: authoredNameSchema,
  description: authoredTextSchema(2_000).default(''),
  labels: z.array(templateLabelSchema).max(templateLabelLimit).default([]),
  dependencies: z
    .array(templateDependencySchema)
    .max(templateDependencyLimit)
    .default([]),
  external_edges: z
    .array(templateExternalEdgeSchema)
    .max(templateExternalEdgeLimit)
    .default([]),
};

export const taskTemplateDocumentSchema = z.strictObject({
  ...templateCommonShape,
  kind: z.literal('task'),
  // A task template is one rooted subtree and therefore never empty.
  nodes: z.array(templateTaskNodeSchema).min(1).max(templateNodeLimit),
});

export const projectTemplateDocumentSchema = z.strictObject({
  ...templateCommonShape,
  kind: z.literal('project'),
  project: templateProjectPlanSchema,
  // A project plan is a forest; a project with no planned tasks is a valid
  // empty forest.
  nodes: z.array(templateTaskNodeSchema).max(templateNodeLimit).default([]),
});

const utf8 = new TextEncoder();

export function templateDocumentByteLength(document: unknown): number {
  return utf8.encode(JSON.stringify(document)).byteLength;
}

/**
 * The portable document union. The size bound is enforced at parse time so an
 * oversized document is rejected before any graph validation or write.
 */
export const templateDocumentSchema = z
  .discriminatedUnion('kind', [
    taskTemplateDocumentSchema,
    projectTemplateDocumentSchema,
  ])
  .refine(
    (document) =>
      templateDocumentByteLength(document) <= templateDocumentByteLimit,
    `A portable template document is at most ${templateDocumentByteLimit} UTF-8 bytes.`,
  );

export type TemplateDocument = z.infer<typeof templateDocumentSchema>;
export type TemplateTaskNode = z.infer<typeof templateTaskNodeSchema>;
export type TemplateLabel = z.infer<typeof templateLabelSchema>;
export type TemplateDependency = z.infer<typeof templateDependencySchema>;
export type TemplateExternalEdge = z.infer<typeof templateExternalEdgeSchema>;

/**
 * App-facing command and read shapes. These are transport-neutral: the domain
 * validates the same objects before any SQL, and a later route slice can reuse
 * them without changing the portable document.
 */
const templateFlagSchema = z.union([
  z.boolean(),
  z.enum(['true', 'false']).transform((value) => value === 'true'),
]);

const templateListLimitSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,2}$/)
  .refine((value) => !/\s/u.test(value))
  .transform(Number)
  .pipe(z.number().int().min(1).max(50))
  .default(20);

const templateCursorSchema = z
  .string()
  .max(1_024)
  .regex(/^[A-Za-z0-9_-]+$/)
  .refine((value) => !value.includes('\n') && !value.includes('\r'));

export const templateVersionSchema = z.number().int().min(1).max(2_147_483_647);

export const templateListQuerySchema = z.strictObject({
  limit: templateListLimitSchema,
  cursor: templateCursorSchema.optional(),
  /** Archived rows are strictly opt-in; the default list is active only. */
  archived: templateFlagSchema.optional(),
});

export const templateSummarySchema = z.strictObject({
  id: z.uuid(),
  project_id: z.uuid(),
  kind: z.enum(['task', 'project']),
  state: z.enum(['active', 'archived']),
  name: authoredNameSchema,
  description: authoredTextSchema(2_000),
  version: templateVersionSchema,
  created_by_id: z.uuid(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  archived_at: z.iso.datetime().nullable(),
  archived_by_id: z.uuid().nullable(),
});

export const templateRecordSchema = templateSummarySchema.extend({
  payload: templateDocumentSchema,
});

export const templateListResponseSchema = z.strictObject({
  templates: z.array(templateSummarySchema).max(50),
  returned: z.number().int().min(0).max(50),
  next_cursor: templateCursorSchema.nullable(),
});

export const templateTaskCaptureInputSchema = z.strictObject({
  task_id: z.uuid(),
  name: authoredNameSchema.optional(),
  description: authoredTextSchema(2_000).optional(),
});

export const templateProjectCaptureInputSchema = z.strictObject({
  name: authoredNameSchema.optional(),
  description: authoredTextSchema(2_000).optional(),
});

export const templateImportInputSchema = z.strictObject({
  document: templateDocumentSchema,
});

export const templatePatchInputSchema = z
  .strictObject({
    expected_version: templateVersionSchema,
    name: authoredNameSchema.optional(),
    description: authoredTextSchema(2_000).optional(),
  })
  .refine(
    (patch) => patch.name !== undefined || patch.description !== undefined,
    'At least one of name or description is required.',
  );

export const templateArchiveInputSchema = z.strictObject({
  expected_version: templateVersionSchema,
  archived: z.boolean(),
});

export const templateApplyInputSchema = z.strictObject({
  expected_version: templateVersionSchema,
});

/**
 * Applying a document can create tasks but never creates links to objects
 * outside the portable plan. External-edge markers are reported as reviewable
 * warnings with no outside identifier.
 */
export const templateApplyWarningSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('external_edge'),
    node: templateNodeKeySchema,
    direction: z.enum(['prerequisite', 'dependent']),
  }),
  z.strictObject({
    kind: z.literal('unmapped_label'),
    label: templateLabelKeySchema,
  }),
]);

export const templateAppliedTaskSchema = z.strictObject({
  key: templateNodeKeySchema,
  task_id: z.uuid(),
  version: templateVersionSchema,
});

export const templateAppliedLabelSchema = z.strictObject({
  key: templateLabelKeySchema,
  label_id: z.uuid().nullable(),
  mapped: z.boolean(),
});

export const templateApplyResultSchema = z.strictObject({
  project_id: z.uuid(),
  tasks: z.array(templateAppliedTaskSchema).max(templateNodeLimit),
  labels: z.array(templateAppliedLabelSchema).max(templateLabelLimit),
  warnings: z
    .array(templateApplyWarningSchema)
    .max(templateExternalEdgeLimit + templateLabelLimit),
});

export type TemplateApplyInput = z.infer<typeof templateApplyInputSchema>;
export type TemplateApplyWarning = z.infer<typeof templateApplyWarningSchema>;
export type TemplateApplyResult = z.infer<typeof templateApplyResultSchema>;

export type TemplateListQuery = z.infer<typeof templateListQuerySchema>;
export type TemplateSummary = z.infer<typeof templateSummarySchema>;
export type TemplateRecord = z.infer<typeof templateRecordSchema>;
export type TemplateListResponse = z.infer<typeof templateListResponseSchema>;
export type TemplateTaskCaptureInput = z.infer<
  typeof templateTaskCaptureInputSchema
>;
export type TemplateProjectCaptureInput = z.infer<
  typeof templateProjectCaptureInputSchema
>;
export type TemplateImportInput = z.infer<typeof templateImportInputSchema>;
export type TemplatePatchInput = z.infer<typeof templatePatchInputSchema>;
export type TemplateArchiveInput = z.infer<typeof templateArchiveInputSchema>;

/**
 * Pure, bounded graph validation for a parsed template document. Structural
 * field shape and per-field caps are enforced by {@link templateDocumentSchema};
 * this function checks only cross-node invariants: duplicate keys and edges,
 * same-template parent/dependency/label references, kind-specific rooting
 * (a single rooted subtree for a task template, a forest for a project
 * template), the depth bound, and wait cycles formed by combining parent edges
 * with dependency edges.
 *
 * It never reads or writes a database and never consults the outside world.
 */
export function validateTemplateDocument(
  document: TemplateDocument,
): { ok: true } | { ok: false; reason: string } {
  if (templateDocumentByteLength(document) > templateDocumentByteLimit) {
    return {
      ok: false,
      reason: `template document exceeds ${templateDocumentByteLimit} UTF-8 bytes`,
    };
  }

  const nodeKeys = new Set<string>();
  for (const node of document.nodes) {
    if (nodeKeys.has(node.key)) {
      return { ok: false, reason: `duplicate node key: ${node.key}` };
    }
    nodeKeys.add(node.key);
  }

  const labelKeys = new Set<string>();
  for (const label of document.labels) {
    if (labelKeys.has(label.key)) {
      return { ok: false, reason: `duplicate label key: ${label.key}` };
    }
    labelKeys.add(label.key);
  }

  const nodesByKey = new Map(document.nodes.map((node) => [node.key, node]));

  for (const node of document.nodes) {
    if (node.parent !== null) {
      if (node.parent === node.key) {
        return {
          ok: false,
          reason: `node ${node.key} cannot be its own parent`,
        };
      }
      if (!nodeKeys.has(node.parent)) {
        return {
          ok: false,
          reason: `node ${node.key} references unknown parent ${node.parent}`,
        };
      }
    }
    const seenLabels = new Set<string>();
    for (const key of node.labels) {
      if (seenLabels.has(key)) {
        return { ok: false, reason: `node ${node.key} repeats label ${key}` };
      }
      if (!labelKeys.has(key)) {
        return {
          ok: false,
          reason: `node ${node.key} references unknown label ${key}`,
        };
      }
      seenLabels.add(key);
    }
  }

  const dependencyEdges = new Set<string>();
  for (const dependency of document.dependencies) {
    if (dependency.prerequisite === dependency.dependent) {
      return {
        ok: false,
        reason: `node ${dependency.prerequisite} cannot depend on itself`,
      };
    }
    if (!nodeKeys.has(dependency.prerequisite)) {
      return {
        ok: false,
        reason: `dependency references unknown prerequisite ${dependency.prerequisite}`,
      };
    }
    if (!nodeKeys.has(dependency.dependent)) {
      return {
        ok: false,
        reason: `dependency references unknown dependent ${dependency.dependent}`,
      };
    }
    const edge = `${dependency.prerequisite}\u0000${dependency.dependent}`;
    if (dependencyEdges.has(edge)) {
      return {
        ok: false,
        reason: `duplicate dependency edge ${dependency.prerequisite} -> ${dependency.dependent}`,
      };
    }
    dependencyEdges.add(edge);
  }

  const externalEdges = new Set<string>();
  for (const marker of document.external_edges) {
    if (!nodeKeys.has(marker.node)) {
      return {
        ok: false,
        reason: `external edge references unknown local node ${marker.node}`,
      };
    }
    const edge = `${marker.node}\u0000${marker.direction}`;
    if (externalEdges.has(edge)) {
      return {
        ok: false,
        reason: `duplicate external edge from ${marker.node} (${marker.direction})`,
      };
    }
    externalEdges.add(edge);
  }

  const roots = document.nodes.filter((node) => node.parent === null);
  if (document.kind === 'task' && roots.length !== 1) {
    return {
      ok: false,
      reason:
        roots.length === 0
          ? 'a task template needs exactly one root node'
          : `a task template needs exactly one root node, found ${roots.length}`,
    };
  }

  // Every node's parent chain must terminate at a root within the depth bound
  // without repeating a node. With kind-specific rooting enforced above, this
  // makes a task template one rooted subtree and a project template a forest.
  for (const node of document.nodes) {
    let current = node;
    let depth = 1;
    const seen = new Set<string>([node.key]);
    while (current.parent !== null) {
      depth += 1;
      if (depth > templateDepthLimit) {
        return {
          ok: false,
          reason: `node ${node.key} is deeper than ${templateDepthLimit} levels`,
        };
      }
      const parent = nodesByKey.get(current.parent);
      if (parent === undefined) {
        return {
          ok: false,
          reason: `node ${node.key} references unknown parent ${current.parent}`,
        };
      }
      if (seen.has(parent.key)) {
        return { ok: false, reason: `hierarchy cycle at ${parent.key}` };
      }
      seen.add(parent.key);
      current = parent;
    }
  }

  const cycle = templateWaitCycle(document);
  if (cycle !== null) {
    return { ok: false, reason: `wait cycle: ${cycle}` };
  }

  return { ok: true };
}

/**
 * Combined parent/dependency wait graph, matching the domain's wait
 * semantics: an unfinished parent waits for its child grouping to finish
 * (`parent -> child`), and a dependent waits for its prerequisite
 * (`dependent -> prerequisite`). Either graph can be acyclic on its own while
 * the union still contains a cycle, so the union is checked explicitly.
 */
function templateWaitCycle(document: TemplateDocument): string | null {
  const edges = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    const list = edges.get(from);
    if (list === undefined) {
      edges.set(from, [to]);
    } else {
      list.push(to);
    }
  };
  for (const node of document.nodes) {
    if (node.parent !== null) {
      link(node.parent, node.key);
    }
  }
  for (const dependency of document.dependencies) {
    link(dependency.dependent, dependency.prerequisite);
  }

  const state = new Map<string, 'visiting' | 'done'>();
  const path: string[] = [];
  const visit = (key: string): string | null => {
    const status = state.get(key);
    if (status === 'done') {
      return null;
    }
    if (status === 'visiting') {
      const start = path.indexOf(key);
      return [...path.slice(start), key].join(' -> ');
    }
    state.set(key, 'visiting');
    path.push(key);
    for (const next of edges.get(key) ?? []) {
      const cycle = visit(next);
      if (cycle !== null) {
        return cycle;
      }
    }
    path.pop();
    state.set(key, 'done');
    return null;
  };

  for (const node of document.nodes) {
    const cycle = visit(node.key);
    if (cycle !== null) {
      return cycle;
    }
  }
  return null;
}
