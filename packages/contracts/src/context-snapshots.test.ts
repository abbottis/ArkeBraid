import { describe, expect, it } from 'vitest';
import {
  contextPolicyCommandSchema,
  contextPolicySchema,
  contextSnapshotDecisionRefSchema,
  contextSnapshotDependencyRefSchema,
  contextSnapshotMetadataByteLimit,
  contextSnapshotMetadataSchema,
  contextSnapshotReadSchema,
  contextSnapshotSchemaVersion,
  contextSnapshotSectionLimit,
  contextSnapshotTextPairByteLimit,
  contextSnapshotTextProjectByteLimit,
  contextSnapshotTextProjectLimit,
  type ContextSnapshotMetadata,
} from './context-snapshots.js';

const taskId = '00000000-0000-4000-8000-000000000004';

function decisionRef(index: number) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    revision: 1,
  };
}

function emptyMetadata(): ContextSnapshotMetadata {
  return {
    decisions: [],
    dependencies: [],
    handoffs: [],
    artifacts: [],
    evidence: [],
    redacted_cross_project: false,
    truncated_sections: [],
    missing_sections: [],
  };
}

describe('context snapshot constants', () => {
  it('pins the single reviewed schema version and fixed bounds', () => {
    expect(contextSnapshotSchemaVersion).toBe(1);
    expect(contextSnapshotSectionLimit).toBe(25);
    expect(contextSnapshotMetadataByteLimit).toBe(16_384);
  });
});

describe('contextSnapshotMetadataSchema', () => {
  it('accepts an empty, fully bounded observation', () => {
    expect(contextSnapshotMetadataSchema.parse(emptyMetadata())).toEqual(
      emptyMetadata(),
    );
  });

  it('rejects any field outside the reviewed capture DTO', () => {
    const withExtra = { ...emptyMetadata(), title: 'authored text' };
    expect(contextSnapshotMetadataSchema.safeParse(withExtra).success).toBe(
      false,
    );
  });

  it('rejects a missing bounded section', () => {
    const missing: Record<string, unknown> = { ...emptyMetadata() };
    delete missing['decisions'];
    expect(contextSnapshotMetadataSchema.safeParse(missing).success).toBe(
      false,
    );
  });

  it('accepts exactly the section limit and rejects one more', () => {
    const atLimit = {
      ...emptyMetadata(),
      decisions: Array.from({ length: contextSnapshotSectionLimit }, (_, i) =>
        decisionRef(i + 1),
      ),
    };
    expect(contextSnapshotMetadataSchema.parse(atLimit)).toEqual(atLimit);

    const overLimit = {
      ...emptyMetadata(),
      decisions: Array.from(
        { length: contextSnapshotSectionLimit + 1 },
        (_, i) => decisionRef(i + 1),
      ),
    };
    expect(contextSnapshotMetadataSchema.safeParse(overLimit).success).toBe(
      false,
    );
  });

  it('records only reviewed section names once each', () => {
    const duplicated = {
      ...emptyMetadata(),
      truncated_sections: ['decisions', 'decisions'],
    };
    expect(contextSnapshotMetadataSchema.safeParse(duplicated).success).toBe(
      false,
    );
    const unknown = {
      ...emptyMetadata(),
      missing_sections: ['working_rules'],
    };
    expect(contextSnapshotMetadataSchema.safeParse(unknown).success).toBe(
      false,
    );
    const valid = {
      ...emptyMetadata(),
      truncated_sections: ['artifacts', 'evidence'],
      missing_sections: ['handoffs'],
    };
    expect(contextSnapshotMetadataSchema.parse(valid)).toEqual(valid);
  });

  it('keeps cross-project edges to a boolean marker, never a count', () => {
    const booleanMarker = { ...emptyMetadata(), redacted_cross_project: true };
    expect(contextSnapshotMetadataSchema.parse(booleanMarker)).toEqual(
      booleanMarker,
    );
    const counted = { ...emptyMetadata(), redacted_cross_project: 3 };
    expect(contextSnapshotMetadataSchema.safeParse(counted).success).toBe(
      false,
    );
  });
});

describe('context snapshot reference schemas', () => {
  it('requires a decision id and a positive revision', () => {
    expect(contextSnapshotDecisionRefSchema.parse(decisionRef(1))).toEqual(
      decisionRef(1),
    );
    expect(
      contextSnapshotDecisionRefSchema.safeParse({
        id: taskId,
        revision: 0,
      }).success,
    ).toBe(false);
    expect(
      contextSnapshotDecisionRefSchema.safeParse({ id: taskId }).success,
    ).toBe(false);
  });

  it('keeps a dependency edge to a scoped id and observed satisfied state', () => {
    const edge = { prerequisite_task_id: taskId, satisfied: true };
    expect(contextSnapshotDependencyRefSchema.parse(edge)).toEqual(edge);
    expect(
      contextSnapshotDependencyRefSchema.safeParse({
        prerequisite_task_id: taskId,
      }).success,
    ).toBe(false);
    expect(
      contextSnapshotDependencyRefSchema.safeParse({
        prerequisite_task_id: taskId,
        satisfied: true,
        title: 'peer title',
      }).success,
    ).toBe(false);
  });
});

describe('context policy', () => {
  it('rejects an unknown mode and accepts the two stored modes', () => {
    expect(
      contextPolicyCommandSchema.safeParse({ mode: 'enabled' }).success,
    ).toBe(true);
    expect(
      contextPolicyCommandSchema.safeParse({ mode: 'disabled' }).success,
    ).toBe(true);
    expect(
      contextPolicyCommandSchema.safeParse({ mode: 'review' }).success,
    ).toBe(false);
    expect(
      contextPolicyCommandSchema.safeParse({ mode: 'enabled', extra: true })
        .success,
    ).toBe(false);
  });

  it('defaults an absent revision to disabled with null fields', () => {
    const policy = contextPolicySchema.parse({
      project_id: taskId,
      mode: 'disabled',
      revision_id: null,
      revision_version: null,
      actor_id: null,
      changed_at: null,
    });
    expect(policy.mode).toBe('disabled');
    expect(policy.revision_version).toBeNull();
    expect(
      contextPolicySchema.safeParse({
        project_id: taskId,
        mode: 'enabled',
        revision_id: taskId,
        revision_version: 0,
        actor_id: taskId,
        changed_at: null,
      }).success,
    ).toBe(false);
  });
});

describe('claim context read', () => {
  it('exposes the fixed bounds', () => {
    expect(contextSnapshotTextProjectLimit).toBe(256);
    expect(contextSnapshotTextProjectByteLimit).toBe(8 * 1024 * 1024);
    expect(contextSnapshotTextPairByteLimit).toBe(160_000);
  });

  it('reports a legacy claim without any snapshot fields', () => {
    const read = contextSnapshotReadSchema.parse({
      state: 'legacy',
      task_id: taskId,
      generation: taskId,
    });
    expect(read.state).toBe('legacy');
    expect(
      contextSnapshotReadSchema.safeParse({
        state: 'legacy',
        task_id: taskId,
      }).success,
    ).toBe(false);
  });

  it('accepts a captured record with restricted, disabled or capacity text', () => {
    const base = {
      state: 'captured' as const,
      task_id: taskId,
      generation: taskId,
      schema_version: 1,
      captured_at: '2026-12-16T00:00:00.000Z',
      author_id: taskId,
      project_version: 4,
      task_version: 7,
      metadata: {
        decisions: [],
        dependencies: [],
        handoffs: [],
        artifacts: [],
        evidence: [],
        redacted_cross_project: false,
        truncated_sections: [],
        missing_sections: [],
      },
    };
    for (const text of [
      { state: 'restricted' },
      { state: 'disabled' },
      { state: 'capacity' },
      { state: 'captured', working_rules: '', acceptance_criteria: '' },
    ]) {
      expect(
        contextSnapshotReadSchema.safeParse({ ...base, text }).success,
      ).toBe(true);
    }
    // A restricted reader never sees content or a size.
    expect(
      contextSnapshotReadSchema.safeParse({
        ...base,
        text: { state: 'restricted', working_rules: 'leak' },
      }).success,
    ).toBe(false);
    // A captured text must carry both authored fields.
    expect(
      contextSnapshotReadSchema.safeParse({
        ...base,
        text: { state: 'captured', working_rules: 'only' },
      }).success,
    ).toBe(false);
  });
});
