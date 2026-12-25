import { createI18n } from '@arkebraid/i18n';
import {
  taskEvidenceListResponseSchema,
  taskEvidenceSchema,
  taskSubmissionCreateSchema,
  taskSubmissionListResponseSchema,
  taskSubmissionSchema,
  type Task,
  type TaskEvidence as TaskEvidenceRow,
} from '@arkebraid/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { describe, expect, it, vi } from 'vitest';
import {
  TaskEvidence,
  TaskEvidenceList,
  evidenceWriteIntent,
  sendEvidenceWrite,
  type EvidenceWriteIntent,
} from './TaskEvidence.js';

const i18n = await createI18n('en');

const actorId = '11111111-1111-4111-8111-111111111111';
const otherId = '66666666-6666-4666-8666-666666666666';
const submissionId = '77777777-7777-4777-8777-777777777777';
const evidenceId = '88888888-8888-4888-8888-888888888888';
const criterionDigest = 'a'.repeat(64);

const task = {
  id: '33333333-3333-4333-8333-333333333333',
  version: 7,
} as Task;

const submission = taskSubmissionSchema.parse({
  id: submissionId,
  workspace_id: '44444444-4444-4444-8444-444444444444',
  project_id: '55555555-5555-4555-8555-555555555555',
  task_id: task.id,
  task_version: 7,
  submitter_id: otherId,
  criterion_ref: 'acceptance_criteria',
  criterion_version: '7',
  criterion_digest: criterionDigest,
  criterion_text: 'It works',
  criteria_missing: false,
  result: 'The checklist is wired',
  restored: false,
  created_at: '2026-01-01T00:00:00.000Z',
});

const observation = taskEvidenceSchema.parse({
  id: evidenceId,
  workspace_id: submission.workspace_id,
  project_id: submission.project_id,
  task_id: task.id,
  provenance: 'external_observation',
  artifact_id: '99999999-9999-4999-8999-999999999999',
  author_id: otherId,
  subject_id: null,
  evidence_id: null,
  submission_id: null,
  progress_id: null,
  task_version: 7,
  artifact: {
    provider: 'github',
    kind: 'pull_request',
    repo_owner: 'abbottis',
    repo_name: 'ArkeBraid',
    external_ref: '7',
    url: 'https://github.com/abbottis/ArkeBraid/pull/7',
    revision: '1.0.0',
    commit: null,
    observed_commit: '0123456789abcdef0123456789abcdef01234567',
    observed_state: 'open',
  },
  criterion_ref: null,
  criterion_version: null,
  criterion_digest: null,
  criterion_text: null,
  criteria_missing: null,
  verdict: 'unknown',
  restored: false,
  created_at: '2026-01-01T00:00:00.000Z',
});

const report = taskEvidenceSchema.parse({
  ...observation,
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  provenance: 'self_report',
  submission_id: submissionId,
  artifact: null,
  artifact_id: null,
  criterion_ref: 'acceptance_criteria',
  criterion_version: '7',
  criterion_digest: criterionDigest,
  criterion_text: 'It works',
  criteria_missing: false,
  verdict: 'satisfied',
});

const restored = taskEvidenceSchema.parse({
  ...report,
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  provenance: 'restored_verified',
  submission_id: null,
  restored: true,
});

function apiFor(evidence: TaskEvidenceRow[]) {
  return {
    request: vi.fn(async (path: string) => {
      if (path.endsWith('/submissions'))
        return taskSubmissionListResponseSchema.parse({
          submissions: [submission],
        });
      if (path.endsWith('/references'))
        return {
          references: [],
          returned: 0,
          next_cursor: null,
        };
      return taskEvidenceListResponseSchema.parse({ evidence });
    }),
  } as unknown as Parameters<typeof TaskEvidence>[0]['api'];
}

const submissionById = new Map([[submission.id, submission]]);

/** The list renders server-side without effects, so it can be asserted directly. */
function list(
  evidence: TaskEvidenceRow[],
  overrides: Partial<Parameters<typeof TaskEvidenceList>[0]> = {},
) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskEvidenceList
        evidence={evidence}
        submissions={[submission]}
        submissionById={submissionById}
        actorId={actorId}
        canVerify
        locale="en"
        timezone="UTC"
        busy={false}
        onVerify={vi.fn()}
        {...overrides}
      />
    </I18nextProvider>,
  );
}

/** Static markup of the panel: no effects run, so this covers the forms only. */
function markup(overrides: Partial<Parameters<typeof TaskEvidence>[0]> = {}) {
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <TaskEvidence
        api={apiFor([])}
        task={task}
        locale="en"
        timezone="UTC"
        actorId={actorId}
        canWrite
        canVerify
        onTaskChanged={vi.fn()}
        {...overrides}
      />
    </I18nextProvider>,
  );
}

describe('task evidence panel', () => {
  it('labels provenance, authored versus provider revision and unknown state', () => {
    const html = list([observation]);
    expect(html).toContain('Provider observation');
    expect(html).toContain('abbottis/ArkeBraid');
    expect(html).toContain('Authored revision 1.0.0, commit unknown');
    expect(html).toContain(
      'Provider commit 0123456789abcdef0123456789abcdef01234567, state Open',
    );
    expect(html).toContain('Unknown');
    expect(html).toContain('https://github.com/abbottis/ArkeBraid/pull/7');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('marks restored history and missing criteria without offering verification', () => {
    const html = list([restored]);
    expect(html).toContain('Restored');
    expect(html).toContain('Restored verification (historical)');
    expect(html).not.toContain('data-testid="task-evidence-verify"');
  });

  it('offers verification only for another principal local submission', () => {
    const html = list([report]);
    expect(html).toContain('data-testid="task-evidence-verify"');
    expect(html).toContain(`data-submission-id="${submissionId}"`);
  });

  it('never offers verification to the submitting principal', () => {
    const html = list([report], { actorId: otherId });
    expect(html).not.toContain('data-testid="task-evidence-verify"');
  });

  it('never offers verification without the effective maintainer role', () => {
    const html = list([report], { canVerify: false });
    expect(html).not.toContain('data-testid="task-evidence-verify"');
  });

  it('hides every write affordance for a read-only detail', () => {
    const html = markup({ canWrite: false });
    expect(html).not.toContain('data-testid="task-evidence-submission-form"');
    expect(html).not.toContain('data-testid="task-evidence-report-form"');
  });

  it('offers the bounded result and report forms to writers', () => {
    const html = markup();
    expect(html).toContain('data-testid="task-evidence-submission-form"');
    expect(html).toContain('data-testid="task-evidence-report-form"');
    expect(html).toContain('maxLength="20000"');
  });

  it('shows the empty state until the reader opens the panel', () => {
    const html = markup();
    expect(html).toContain('data-testid="task-evidence-empty"');
    expect(html).toContain('No evidence or result submissions recorded yet.');
  });
});

describe('evidence write intents', () => {
  const body = taskSubmissionCreateSchema.parse({ result: 'It works' });
  const path = `/tasks/${encodeURIComponent(task.id)}/submissions`;

  it('reuses one key across an ambiguous failure and a manual retry', async () => {
    const calls: { key: unknown; method: unknown; csrf: unknown }[] = [];
    const api = {
      request: vi.fn(
        async (_path: string, _schema: unknown, options: object) => {
          const request = options as {
            idempotencyKey?: unknown;
            method?: unknown;
            csrf?: unknown;
          };
          calls.push({
            key: request.idempotencyKey,
            method: request.method,
            csrf: request.csrf,
          });
          if (calls.length === 1) throw new TypeError('response was lost');
          return taskSubmissionSchema.parse(submission);
        },
      ),
    } as unknown as Parameters<typeof sendEvidenceWrite>[0]['api'];
    const first = evidenceWriteIntent(null, task.id, 'submission', body);
    const intent: EvidenceWriteIntent = first;
    const controller = new AbortController();

    await expect(
      sendEvidenceWrite({
        api,
        path,
        schema: taskSubmissionSchema,
        body,
        intent,
        signal: controller.signal,
      }),
    ).rejects.toThrow('response was lost');
    await expect(
      sendEvidenceWrite({
        api,
        path,
        schema: taskSubmissionSchema,
        body,
        intent,
        signal: controller.signal,
      }),
    ).resolves.toMatchObject({ id: submissionId });

    expect(calls).toHaveLength(2);
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.csrf).toBe(true);
    expect(calls[0]?.key).toBe(intent.key);
    expect(calls[1]?.key).toBe(calls[0]?.key);
  });

  it('keeps the same intent for the same task, action and payload', () => {
    const first = evidenceWriteIntent(null, task.id, 'submission', body);
    expect(evidenceWriteIntent(first, task.id, 'submission', body)).toBe(first);
    expect(evidenceWriteIntent(first, task.id, 'report', body).key).not.toBe(
      first.key,
    );
    expect(
      evidenceWriteIntent(first, otherId, 'submission', body).key,
    ).not.toBe(first.key);
    expect(
      evidenceWriteIntent(first, task.id, 'submission', {
        result: 'It works differently',
      }).key,
    ).not.toBe(first.key);
  });

  it('starts a fresh key once an accepted result clears the intent', () => {
    const first = evidenceWriteIntent(null, task.id, 'report', {
      artifact_id: null,
      verdict: 'satisfied',
    });
    const cleared = evidenceWriteIntent(null, task.id, 'report', {
      artifact_id: null,
      verdict: 'satisfied',
    });
    expect(cleared.key).not.toBe(first.key);
  });
});
