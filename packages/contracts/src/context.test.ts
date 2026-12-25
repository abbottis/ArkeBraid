import { describe, expect, it } from 'vitest';
import {
  contextDecisionSchema,
  contextDecisionsSectionSchema,
  contextEvidenceSectionSchema,
  contextHttpQuerySchema,
  projectContextResponseSchema,
} from './context.js';

const id = (last: number) => `00000000-0000-4000-8000-00000000000${last}`;
const instant = '2026-11-19T00:00:00.000Z';

function decision(overrides: Record<string, unknown> = {}) {
  return {
    id: id(5),
    revision: 1,
    state: 'accepted',
    title: 'Ship staged ordering',
    body: 'Body',
    body_truncated: false,
    origin: {
      origin_kind: 'prose',
      origin_question_id: null,
      origin_answer_revision: null,
    },
    created_by: {
      id: id(2),
      workspace_id: id(1),
      kind: 'human',
      display_name: 'Ada',
    },
    created_at: instant,
    links: [],
    detail: `/api/v1/projects/${id(3)}/decisions/${id(5)}`,
    ...overrides,
  };
}

function baseContext() {
  return {
    identity: {
      principal: {
        id: id(2),
        workspace_id: id(1),
        kind: 'human',
        display_name: 'Ada',
      },
      access: { level: 'read', pull_enabled: false },
    },
    project: {
      id: id(3),
      workspace_id: id(1),
      name: 'Project',
      description: '',
      objective: '',
      working_rules: '',
      repo_url: null,
      repo_default_branch: null,
      repo_monorepo_dir: null,
      status: 'active',
      version: 1,
      created_at: instant,
      updated_at: instant,
      detail: `/api/v1/projects/${id(3)}`,
    },
    assigned_work: {
      limit: 10,
      returned: 0,
      truncated: false,
      next_cursor: null,
      continuation: null,
      items: [],
    },
    ready_work: {
      status: 'available',
      scope: 'eligible_flat_leaf',
      limit: 10,
      returned: 0,
      truncated: false,
      next_cursor: null,
      continuation: null,
      items: [],
    },
    addressed_questions: {
      limit: 5,
      returned: 0,
      truncated: false,
      next_cursor: null,
      continuation: null,
      items: [],
    },
    requested_questions: {
      limit: 5,
      returned: 0,
      truncated: false,
      next_cursor: null,
      continuation: null,
      items: [],
    },
    recent_handoffs: {
      limit: 5,
      returned: 0,
      truncated: false,
      next_cursor: null,
      continuation: null,
      items: [],
    },
    prerequisites_blockers: {
      limit: 5,
      returned: 0,
      truncated: false,
      next_cursor: null,
      continuation: null,
      items: [],
    },
    truncation: { sections: [] },
    freshness: {
      as_of: instant,
      mode: 'repeatable_read_snapshot',
      consistency: 'single_read_transaction',
      read_only: true,
      guarantees: ['No writes'],
      does_not_guarantee: ['External state'],
    },
  };
}

describe('context decision projection', () => {
  it('accepts a bounded link list and the project-scoped detail path', () => {
    const value = contextDecisionSchema.parse(
      decision({
        links: [
          { task_id: id(9), number: 7, detail: `/api/v1/tasks/${id(9)}` },
        ],
      }),
    );
    expect(value.links).toHaveLength(1);
    expect(value.detail).toContain('/projects/');
  });

  it('rejects more than the declared link limit', () => {
    expect(
      contextDecisionSchema.safeParse(
        decision({
          links: Array.from({ length: 11 }, (_, index) => ({
            task_id: id(index + 20),
            number: index + 1,
            detail: `/api/v1/tasks/${id(index + 20)}`,
          })),
        }),
      ).success,
    ).toBe(false);
  });

  it('parses the opt-in decisions query without changing the legacy shape', () => {
    expect(contextHttpQuerySchema.parse({})).toEqual({ limit: 5 });
    expect(contextHttpQuerySchema.parse({ decisions: 'true' })).toEqual({
      limit: 5,
      decisions: true,
    });
    expect(contextHttpQuerySchema.parse({ decisions: 'false' })).toEqual({
      limit: 5,
      decisions: false,
    });
    expect(contextHttpQuerySchema.safeParse({ decisions: 'yes' }).success).toBe(
      false,
    );
  });

  it('omits the decisions section unless it was requested', () => {
    const parsed = projectContextResponseSchema.parse(baseContext());
    expect(parsed.decisions).toBeUndefined();
    expect(parsed.truncation.sections).toEqual([]);
  });

  it('accepts an opt-in decisions section with its continuation', () => {
    const section = contextDecisionsSectionSchema.parse({
      status: 'available',
      scope: 'current_accepted_decisions',
      items: [decision()],
      limit: 5,
      returned: 1,
      total: 1,
      truncated: false,
      next_cursor: null,
      continuation: {
        path: `/api/v1/projects/${id(3)}/decisions`,
        query: { limit: 5, state: 'accepted' },
      },
    });
    const parsed = projectContextResponseSchema.parse({
      ...baseContext(),
      decisions: section,
      truncation: {
        sections: [
          {
            section: 'decisions',
            limit: 5,
            returned: 1,
            total: 1,
            truncated: false,
            next_cursor: null,
          },
        ],
      },
    });
    expect(parsed.decisions?.items).toHaveLength(1);
    expect(parsed.decisions?.continuation?.path).toContain('/decisions');
  });

  it('parses the opt-in evidence query without changing the legacy shape', () => {
    expect(contextHttpQuerySchema.parse({ evidence: 'true' })).toEqual({
      limit: 5,
      evidence: true,
    });
    expect(contextHttpQuerySchema.parse({ evidence: 'false' })).toEqual({
      limit: 5,
      evidence: false,
    });
    expect(contextHttpQuerySchema.safeParse({ evidence: 'yes' }).success).toBe(
      false,
    );
  });

  it('omits the evidence section unless it was requested', () => {
    const parsed = projectContextResponseSchema.parse(baseContext());
    expect(parsed.evidence).toBeUndefined();
  });

  it('accepts an opt-in evidence section with its continuation', () => {
    const section = contextEvidenceSectionSchema.parse({
      status: 'available',
      scope: 'project_evidence',
      items: [
        {
          id: id(6),
          provenance: 'self_report',
          verdict: 'satisfied',
          task: {
            id: id(4),
            number: 12,
            title: 'Evidence task',
            detail: `/api/v1/tasks/${id(4)}`,
          },
          artifact: {
            provider: 'https',
            kind: 'document_url',
            repo_owner: null,
            repo_name: null,
            external_ref: null,
            url: 'https://example.test/spec',
            revision: null,
            commit: null,
            observed_state: null,
          },
          criterion_ref: 'acceptance_criteria',
          criterion_version: '2',
          criterion_digest: 'a'.repeat(64),
          criteria_missing: false,
          submission_id: null,
          created_at: instant,
          detail: `/api/v1/tasks/${id(4)}/evidence`,
        },
      ],
      limit: 5,
      returned: 1,
      total: 1,
      truncated: false,
      next_cursor: null,
      continuation: {
        path: `/api/v1/projects/${id(3)}/context`,
        query: { limit: '5', evidence: 'true' },
      },
    });
    const parsed = projectContextResponseSchema.parse({
      ...baseContext(),
      evidence: section,
      truncation: {
        sections: [
          {
            section: 'evidence',
            limit: 5,
            returned: 1,
            total: 1,
            truncated: false,
            next_cursor: null,
          },
        ],
      },
    });
    expect(parsed.evidence?.items).toHaveLength(1);
    expect(parsed.evidence?.items[0]?.task.number).toBe(12);
  });
});
