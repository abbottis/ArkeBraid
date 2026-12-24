import { z } from 'zod';

/**
 * Owner-chosen restriction for a named agent's project grant. `NULL` (absent)
 * is the legacy mode: every capability the current code already grants an
 * agent credential. A preset never grants broader rights than legacy.
 */
export const agentPresetSchema = z.enum(['planner', 'worker', 'reviewer']);
export type AgentPreset = z.infer<typeof agentPresetSchema>;

/** Coarse capability classes an action maps to. */
export const agentCapabilitySchema = z.enum([
  'read',
  'plan',
  'collaborate',
  'execute',
  'propose',
  'maintain',
  'review',
]);
export type AgentCapability = z.infer<typeof agentCapabilitySchema>;

/**
 * Exhaustive action vocabulary for every domain entry point an agent
 * credential can reach. Names follow the domain operation, never an HTTP
 * method or route path (a trash operation is `*.trash`, not `*.delete`).
 */
export const AGENT_ACTIONS = [
  'read',
  'idea.create',
  'idea.update',
  'idea.trash',
  'idea.restore',
  'idea.convert',
  'task.create',
  'task.update',
  'task.trash',
  'task.restore',
  'task.move',
  'task.cancel',
  'task.reopen',
  'task.label.set',
  'dependency.add',
  'dependency.remove',
  'link.create',
  'link.delete',
  'reference.add',
  'reference.remove',
  'question.create',
  'question.withdraw',
  'question.reopen',
  'question.reassign',
  'comment.create',
  'question.answer',
  'question.comment',
  'claim',
  'release',
  'complete',
  'recover',
  'progress',
  'result',
  'handoff',
  'decision.propose',
  'decision.revise',
  'project.update',
  'project.pause',
  'project.resume',
  'project.archive',
  'project.unarchive',
  'project.label.create',
  'project.label.update',
  'project.label.delete',
  'member.list',
  'member.grant',
  'member.revoke',
  'export',
  'import',
  'inbox.preview',
  'decision.accept',
  'decision.reject',
  'decision.supersede',
] as const;

export type AgentAction = (typeof AGENT_ACTIONS)[number];
export const agentActionSchema = z.enum(AGENT_ACTIONS);

/**
 * The single central classification. The mapped type makes this exhaustive:
 * adding an action to {@link AGENT_ACTIONS} without classifying it is a
 * compile error.
 */
export const AGENT_ACTION_CAPABILITY: {
  readonly [action in AgentAction]: AgentCapability;
} = {
  read: 'read',
  'idea.create': 'plan',
  'idea.update': 'plan',
  'idea.trash': 'plan',
  'idea.restore': 'plan',
  'idea.convert': 'plan',
  'task.create': 'plan',
  'task.update': 'plan',
  'task.trash': 'plan',
  'task.restore': 'plan',
  'task.move': 'plan',
  'task.cancel': 'plan',
  'task.reopen': 'plan',
  'task.label.set': 'plan',
  'dependency.add': 'plan',
  'dependency.remove': 'plan',
  'link.create': 'plan',
  'link.delete': 'plan',
  'reference.add': 'plan',
  'reference.remove': 'plan',
  'question.create': 'plan',
  'question.withdraw': 'plan',
  'question.reopen': 'plan',
  'question.reassign': 'plan',
  'comment.create': 'collaborate',
  'question.answer': 'collaborate',
  'question.comment': 'collaborate',
  claim: 'execute',
  release: 'execute',
  complete: 'execute',
  recover: 'execute',
  progress: 'execute',
  result: 'execute',
  handoff: 'execute',
  'decision.propose': 'propose',
  'decision.revise': 'propose',
  'project.update': 'maintain',
  'project.pause': 'maintain',
  'project.resume': 'maintain',
  'project.archive': 'maintain',
  'project.unarchive': 'maintain',
  'project.label.create': 'maintain',
  'project.label.update': 'maintain',
  'project.label.delete': 'maintain',
  'member.list': 'maintain',
  'member.grant': 'maintain',
  'member.revoke': 'maintain',
  export: 'maintain',
  import: 'maintain',
  'inbox.preview': 'maintain',
  'decision.accept': 'review',
  'decision.reject': 'review',
  'decision.supersede': 'review',
};

/**
 * Capabilities each preset opts into. `reviewer` is a read + nonbinding
 * participation placeholder in WP07; no preset grants `maintain` or `review`.
 */
export const AGENT_PRESET_CAPABILITIES: Readonly<
  Record<AgentPreset, ReadonlySet<AgentCapability>>
> = {
  planner: new Set<AgentCapability>(['read', 'plan', 'collaborate', 'propose']),
  worker: new Set<AgentCapability>(['read', 'collaborate', 'execute']),
  reviewer: new Set<AgentCapability>(['read', 'collaborate']),
};

/** Legacy (`NULL`) preset: exactly the capabilities the current code grants. */
export const LEGACY_AGENT_CAPABILITIES: ReadonlySet<AgentCapability> =
  new Set<AgentCapability>([
    'read',
    'plan',
    'collaborate',
    'execute',
    'propose',
    'maintain',
  ]);

export function isAgentPreset(value: unknown): value is AgentPreset {
  return (
    typeof value === 'string' && agentPresetSchema.safeParse(value).success
  );
}

/**
 * Whether `preset` permits `action`. A `NULL` preset is legacy. An unknown
 * preset or action fails closed (`false`) and never relaxes access.
 */
export function presetAllows(
  preset: AgentPreset | null,
  action: AgentAction,
): boolean {
  const capability: AgentCapability | undefined =
    AGENT_ACTION_CAPABILITY[action];
  if (capability === undefined) return false;
  if (preset === null) return LEGACY_AGENT_CAPABILITIES.has(capability);
  return AGENT_PRESET_CAPABILITIES[preset].has(capability);
}
