import { describe, expect, it } from 'vitest';
import {
  AGENT_ACTION_CAPABILITY,
  AGENT_ACTIONS,
  AGENT_PRESET_CAPABILITIES,
  LEGACY_AGENT_CAPABILITIES,
  agentActionSchema,
  agentPresetSchema,
  isAgentPreset,
  presetAllows,
  type AgentAction,
  type AgentCapability,
  type AgentPreset,
} from './index.js';

describe('agent capability contract', () => {
  it('classifies every registered action exactly once', () => {
    expect(Object.keys(AGENT_ACTION_CAPABILITY).sort()).toEqual(
      [...AGENT_ACTIONS].sort(),
    );
    for (const action of AGENT_ACTIONS) {
      expect(agentActionSchema.safeParse(action).success).toBe(true);
      expect(AGENT_ACTION_CAPABILITY[action]).toBeDefined();
    }
  });

  it('keeps a legacy NULL grant equivalent to the full pre-preset set', () => {
    const legacy = new Set<AgentCapability>([
      'read',
      'plan',
      'collaborate',
      'execute',
      'propose',
      'maintain',
    ]);
    expect([...LEGACY_AGENT_CAPABILITIES].sort()).toEqual([...legacy].sort());
    // Legacy grants exactly the capabilities the current code grants an agent
    // credential: every classified action except the human-only review ones.
    for (const action of AGENT_ACTIONS)
      expect(presetAllows(null, action)).toBe(
        legacy.has(AGENT_ACTION_CAPABILITY[action]),
      );
    expect(
      AGENT_ACTIONS.filter((action) => !presetAllows(null, action)).sort(),
    ).toEqual(['decision.accept', 'decision.reject', 'decision.supersede']);
  });

  it('never lets a preset reach the review capability', () => {
    for (const preset of Object.keys(
      AGENT_PRESET_CAPABILITIES,
    ) as AgentPreset[]) {
      expect(AGENT_PRESET_CAPABILITIES[preset].has('review')).toBe(false);
      expect(presetAllows(preset, 'decision.accept')).toBe(false);
      expect(presetAllows(preset, 'decision.reject')).toBe(false);
      expect(presetAllows(preset, 'decision.supersede')).toBe(false);
    }
  });

  it('grants each preset exactly its declared capabilities', () => {
    expect([...AGENT_PRESET_CAPABILITIES.planner].sort()).toEqual(
      ['collaborate', 'plan', 'propose', 'read'].sort(),
    );
    expect([...AGENT_PRESET_CAPABILITIES.worker].sort()).toEqual(
      ['collaborate', 'execute', 'read'].sort(),
    );
    expect([...AGENT_PRESET_CAPABILITIES.reviewer].sort()).toEqual(
      ['collaborate', 'read'].sort(),
    );
  });

  it('maps representative actions to their capability', () => {
    const expected: [AgentAction, AgentCapability][] = [
      ['read', 'read'],
      ['task.create', 'plan'],
      ['idea.trash', 'plan'],
      ['task.label.set', 'plan'],
      ['dependency.add', 'plan'],
      ['comment.create', 'collaborate'],
      ['question.answer', 'collaborate'],
      ['question.comment', 'collaborate'],
      ['claim', 'execute'],
      ['result', 'execute'],
      ['handoff', 'execute'],
      ['decision.propose', 'propose'],
      ['decision.revise', 'propose'],
      ['project.update', 'maintain'],
      ['project.pause', 'maintain'],
      ['member.grant', 'maintain'],
      ['import', 'maintain'],
      ['decision.accept', 'review'],
    ];
    for (const [action, capability] of expected)
      expect(AGENT_ACTION_CAPABILITY[action]).toBe(capability);
  });

  it('fails closed for an unknown preset or action', () => {
    expect(isAgentPreset('worker')).toBe(true);
    expect(isAgentPreset('owner')).toBe(false);
    expect(isAgentPreset(null)).toBe(false);
    expect(agentPresetSchema.safeParse('worker').success).toBe(true);
    expect(agentPresetSchema.safeParse('owner').success).toBe(false);
    expect(presetAllows('worker', 'not-an-action' as AgentAction)).toBe(false);
  });

  it('applies the per-preset boundaries', () => {
    expect(presetAllows('planner', 'task.create')).toBe(true);
    expect(presetAllows('planner', 'claim')).toBe(false);
    expect(presetAllows('planner', 'project.update')).toBe(false);

    expect(presetAllows('worker', 'claim')).toBe(true);
    expect(presetAllows('worker', 'result')).toBe(true);
    expect(presetAllows('worker', 'task.create')).toBe(false);
    expect(presetAllows('worker', 'comment.create')).toBe(true);

    expect(presetAllows('reviewer', 'read')).toBe(true);
    expect(presetAllows('reviewer', 'question.answer')).toBe(true);
    expect(presetAllows('reviewer', 'claim')).toBe(false);
    expect(presetAllows('reviewer', 'task.create')).toBe(false);
  });
});
