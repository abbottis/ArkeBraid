import { describe, expect, it } from 'vitest';
import {
  answerRevisionSchema,
  errorEnvelopeSchema,
  handoffReceiptSchema,
  projectQuestionCreateSchema,
  questionAnswerSchema,
  questionHistoryQuerySchema,
  questionHistorySchema,
  questionListQuerySchema,
  questionReasonSchema,
  questionReassignSchema,
  questionSchema,
  taskHandoffSchema,
  taskProgressSchema,
  taskQuestionCreateSchema,
  taskResultSchema,
} from './index.js';

const questionId = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const taskId = '00000000-0000-4000-8000-000000000003';
const generation = '00000000-0000-4000-8000-000000000004';
const instant = '2026-11-16T17:00:00.000Z';
const authored = '  Which audience? e\u0301 😀\r\n';
const create = { addressee_id: principalId, text: authored };
const revision = {
  id: generation,
  question_id: questionId,
  revision: 1,
  question_version: 2,
  author_id: principalId,
  answer: '  Existing customers 😀\r\n',
  choice: null,
  choice_text: null,
  created_at: instant,
};
const question = {
  id: questionId,
  workspace_id: generation,
  project_id: taskId,
  task_id: null,
  requester_id: principalId,
  requester: { id: principalId, kind: 'agent', display_name: 'Author' },
  addressee_id: principalId,
  addressee: { id: principalId, kind: 'agent', display_name: 'Recipient' },
  text: authored,
  choices: [],
  blocking: false,
  state: 'open',
  version: 1,
  answer_revision: 0,
  current_answer: null,
  created_at: instant,
  updated_at: instant,
};

describe('question creation and immutable intent contracts', () => {
  it('keeps project questions origin-free and supplies exact canonical defaults', () => {
    const expected = { ...create, choices: [], blocking: false };
    expect(projectQuestionCreateSchema.parse(create)).toEqual(expected);
    expect(taskQuestionCreateSchema.parse(create)).toEqual(expected);
    expect(
      taskQuestionCreateSchema.parse({ ...create, blocking: true }),
    ).toEqual({ ...expected, blocking: true });
    expect(
      projectQuestionCreateSchema.safeParse({ ...create, blocking: true })
        .success,
    ).toBe(false);
    expect(
      projectQuestionCreateSchema.safeParse({ ...create, task_id: taskId })
        .success,
    ).toBe(false);
  });

  it.each([
    'id',
    'workspace_id',
    'project_id',
    'task_id',
    'requester_id',
    'actor_id',
    'state',
    'version',
    'answer_revision',
    'generation',
  ])('rejects client ownership of creation field %s', (field) => {
    for (const schema of [
      projectQuestionCreateSchema,
      taskQuestionCreateSchema,
    ])
      expect(
        schema.safeParse({ ...create, [field]: principalId }).success,
      ).toBe(false);
  });

  it('requires a real addressed participant and nonblank authored question', () => {
    for (const bad of [undefined, null, '', 'invalid'])
      expect(
        taskQuestionCreateSchema.safeParse({ ...create, addressee_id: bad })
          .success,
      ).toBe(false);
    for (const bad of ['', ' \t\r\n', '\u00a0', null, 3])
      expect(
        taskQuestionCreateSchema.safeParse({ ...create, text: bad }).success,
      ).toBe(false);
  });

  it('bounds Unicode by code points while preserving whitespace and normalisation', () => {
    expect(
      taskQuestionCreateSchema.parse({ ...create, text: '😀'.repeat(20_000) })
        .text,
    ).toHaveLength(40_000);
    expect(
      taskQuestionCreateSchema.safeParse({
        ...create,
        text: '😀'.repeat(20_001),
      }).success,
    ).toBe(false);
    expect(taskQuestionCreateSchema.parse(create).text).toBe(authored);
    expect(
      questionReasonSchema.parse({ reason: '😀'.repeat(1_000) }).reason,
    ).toHaveLength(2_000);
    expect(
      questionReasonSchema.safeParse({ reason: '😀'.repeat(1_001) }).success,
    ).toBe(false);
  });

  it.each(['\0', '\uD800', '\uDC00'])(
    'rejects unsupported authored encoding %j in all collaboration fields',
    (bad) => {
      expect(
        taskQuestionCreateSchema.safeParse({ ...create, text: `Text${bad}` })
          .success,
      ).toBe(false);
      expect(
        taskQuestionCreateSchema.safeParse({
          ...create,
          choices: [`Choice${bad}`],
        }).success,
      ).toBe(false);
      expect(
        questionAnswerSchema.safeParse({ answer: `Answer${bad}` }).success,
      ).toBe(false);
      expect(
        questionReasonSchema.safeParse({ reason: `Reason${bad}` }).success,
      ).toBe(false);
      expect(
        taskHandoffSchema.safeParse({ generation, note: `Note${bad}` }).success,
      ).toBe(false);
      expect(
        taskResultSchema.safeParse({ generation, result: `Result${bad}` })
          .success,
      ).toBe(false);
    },
  );

  it('keeps bounded distinct choices literally without trimming or Unicode folding', () => {
    const values = ['  First  ', 'é', 'e\u0301', '😀'.repeat(200)];
    expect(
      taskQuestionCreateSchema.parse({ ...create, choices: values }).choices,
    ).toEqual(values);
    expect(
      taskQuestionCreateSchema.safeParse({
        ...create,
        choices: ['same', 'same'],
      }).success,
    ).toBe(false);
    expect(
      taskQuestionCreateSchema.safeParse({
        ...create,
        choices: ['😀'.repeat(201)],
      }).success,
    ).toBe(false);
    expect(
      taskQuestionCreateSchema.safeParse({
        ...create,
        choices: Array.from({ length: 20 }, (_, n) => String(n)),
      }).success,
    ).toBe(true);
    expect(
      taskQuestionCreateSchema.safeParse({
        ...create,
        choices: Array.from({ length: 21 }, (_, n) => String(n)),
      }).success,
    ).toBe(false);
    for (const value of [null, 'choice', [''], [' \n'], [1], [{}]])
      expect(
        taskQuestionCreateSchema.safeParse({ ...create, choices: value })
          .success,
      ).toBe(false);
  });
});

describe('explicit answer and question action contracts', () => {
  it('supports authored free answers or an explicit choice, never an empty accidental answer', () => {
    expect(questionAnswerSchema.parse({ answer: authored })).toEqual({
      answer: authored,
      choice: null,
    });
    expect(questionAnswerSchema.parse({ choice: 0 })).toEqual({
      answer: '',
      choice: 0,
    });
    expect(
      questionAnswerSchema.safeParse({ answer: ' ', choice: 19 }).success,
    ).toBe(true);
    for (const value of [
      {},
      { answer: '' },
      { answer: ' \n' },
      { choice: null },
      { answer: null },
      { answer: 'yes', author_id: principalId },
    ])
      expect(questionAnswerSchema.safeParse(value).success).toBe(false);
  });

  it.each([-1, 20, 1.5, '0', true, Number.NaN])(
    'rejects invalid answer-choice index %j',
    (choice) => {
      expect(questionAnswerSchema.safeParse({ choice }).success).toBe(false);
    },
  );

  it('requires a reason for withdraw/reopen/reassign and protects managed fields', () => {
    expect(questionReasonSchema.parse({ reason: authored })).toEqual({
      reason: authored,
    });
    expect(
      questionReassignSchema.parse({
        addressee_id: principalId,
        reason: authored,
      }),
    ).toEqual({ addressee_id: principalId, reason: authored });
    for (const value of [
      {},
      { reason: '' },
      { reason: ' \n' },
      { reason: authored, author_id: principalId },
      { reason: authored, state: 'open' },
    ])
      expect(questionReasonSchema.safeParse(value).success).toBe(false);
    expect(questionReassignSchema.safeParse({ reason: authored }).success).toBe(
      false,
    );
    expect(
      questionReassignSchema.safeParse({
        addressee_id: principalId,
        reason: authored,
        requester_id: principalId,
      }).success,
    ).toBe(false);
  });
});

describe('current-generation intermediate result and handoff contracts', () => {
  it('requires a nonblank saved result and does not expose release or actor controls', () => {
    expect(taskResultSchema.parse({ generation, result: authored })).toEqual({
      generation,
      result: authored,
    });
    for (const value of [
      { result: authored },
      { generation: null, result: authored },
      { generation, result: '' },
      { generation, result: ' \n' },
      { generation, result: authored, release: true },
      { generation, result: authored, author_id: principalId },
    ])
      expect(taskResultSchema.safeParse(value).success).toBe(false);
  });

  it('saves a progress note or a nested question and defaults to explicit release', () => {
    expect(taskHandoffSchema.parse({ generation, note: authored })).toEqual({
      generation,
      note: authored,
      release: true,
    });
    expect(
      taskHandoffSchema.parse({ generation, release: false, question: create }),
    ).toEqual({
      generation,
      note: '',
      release: false,
      question: { ...create, choices: [], blocking: false },
    });
    for (const value of [
      { generation },
      { generation, note: ' \n' },
      { note: authored },
      { generation, note: authored, release: 'true' },
      {
        generation,
        note: authored,
        question: { ...create, requester_id: principalId },
      },
      { generation, note: authored, lifecycle: 'done' },
    ])
      expect(taskHandoffSchema.safeParse(value).success).toBe(false);
  });

  it('accepts a structured handoff receipt without a note or nested question', () => {
    const receipt = {
      summary: '  Saved e\u0301 😀\r\n',
      open_items: ['Follow up with the reviewer'],
      blockers: ['Waiting on access'],
      suggested_next_actor_id: principalId,
    };
    expect(handoffReceiptSchema.parse(receipt)).toEqual(receipt);
    expect(handoffReceiptSchema.parse({})).toEqual({
      summary: '',
      open_items: [],
      blockers: [],
      suggested_next_actor_id: null,
    });
    expect(taskHandoffSchema.parse({ generation, receipt })).toEqual({
      generation,
      note: '',
      release: true,
      receipt,
    });
    for (const value of [
      { generation },
      { generation, receipt: null },
      { generation, receipt: { summary: 'x'.repeat(2_001) } },
      { generation, receipt: { open_items: [''] } },
      { generation, receipt: { blockers: [' \n'] } },
      {
        generation,
        receipt: {
          open_items: Array.from({ length: 21 }, (_, n) => `item ${n}`),
        },
      },
      {
        generation,
        receipt: { suggested_next_actor_id: 'not-a-uuid' },
      },
      { generation, receipt: { unexpected: true } },
    ])
      expect(taskHandoffSchema.safeParse(value).success).toBe(false);
  });
});

describe('durable collaboration projections and scoped list contracts', () => {
  it('retains old answers when reopened and exposes full authored answer/revision', () => {
    expect(questionSchema.parse(question)).toEqual(question);
    const answered = {
      ...question,
      state: 'answered',
      version: 2,
      answer_revision: 1,
      current_answer: revision,
    };
    expect(questionSchema.parse(answered)).toEqual(answered);
    const reopened = { ...answered, state: 'open', version: 3 };
    expect(questionSchema.parse(reopened)).toEqual(reopened);
    expect(answerRevisionSchema.parse(revision)).toEqual(revision);
  });

  it('rejects inconsistent blocker, answer and participant projections', () => {
    for (const value of [
      { ...question, blocking: true },
      { ...question, state: 'answered' },
      { ...question, current_answer: revision },
      { ...question, answer_revision: 1 },
      { ...question, requester_id: taskId },
      { ...question, addressee_id: taskId },
      { ...question, version: 1, answer_revision: 1, current_answer: revision },
      { ...question, version: 3, answer_revision: 2, current_answer: revision },
      { ...question, private_hash: 'secret' },
    ])
      expect(questionSchema.safeParse(value).success).toBe(false);
    expect(
      questionSchema.safeParse({ ...question, task_id: taskId, blocking: true })
        .success,
    ).toBe(true);
  });

  it('binds choice-only answers to a retained chosen label and bounded indexes', () => {
    expect(
      answerRevisionSchema.safeParse({
        ...revision,
        answer: '',
        choice: 0,
        choice_text: 'First',
      }).success,
    ).toBe(true);
    for (const value of [
      { ...revision, answer: '' },
      { ...revision, choice: 0 },
      { ...revision, choice_text: 'First' },
      { ...revision, answer: '', choice: 20, choice_text: 'First' },
      { ...revision, author_hash: 'secret' },
    ])
      expect(answerRevisionSchema.safeParse(value).success).toBe(false);
  });

  it('distinguishes a saved result from a released or question-bearing handoff', () => {
    const progress = {
      id: questionId,
      task_id: taskId,
      generation,
      author_id: principalId,
      kind: 'result',
      note: authored,
      question_id: null,
      released: false,
      created_at: instant,
    };
    expect(taskProgressSchema.parse(progress)).toEqual({
      ...progress,
      handoff_receipt: null,
    });
    expect(
      taskProgressSchema.safeParse({ ...progress, released: true }).success,
    ).toBe(false);
    expect(
      taskProgressSchema.safeParse({ ...progress, question_id: questionId })
        .success,
    ).toBe(false);
    expect(
      taskProgressSchema.safeParse({
        ...progress,
        kind: 'handoff',
        released: true,
      }).success,
    ).toBe(true);
    expect(
      taskProgressSchema.safeParse({
        ...progress,
        kind: 'handoff',
        note: '',
        question_id: questionId,
      }).success,
    ).toBe(true);
  });

  it('accepts a receipt-only handoff with an empty note and no question', () => {
    const progress = {
      id: questionId,
      task_id: taskId,
      generation,
      author_id: principalId,
      kind: 'handoff',
      note: '',
      question_id: null,
      released: true,
      created_at: instant,
      handoff_receipt: {
        summary: 'Done step 1',
        open_items: ['Check edge case'],
        blockers: [],
        suggested_next_actor_id: null,
      },
    };
    expect(taskProgressSchema.parse(progress)).toEqual(progress);
    expect(
      taskProgressSchema.safeParse({ ...progress, handoff_receipt: null })
        .success,
    ).toBe(false);
  });

  it('keeps bounded action history and accepts the question blocker error contract', () => {
    const history = {
      id: generation,
      question_id: questionId,
      question_version: 1,
      event: 'created',
      author_id: principalId,
      reason: '',
      state: 'open',
      addressee_id: principalId,
      created_at: instant,
    };
    expect(questionHistorySchema.parse(history)).toEqual(history);
    expect(
      questionHistorySchema.safeParse({ ...history, event: 'comment' }).success,
    ).toBe(false);
    expect(
      errorEnvelopeSchema.safeParse({
        error: {
          code: 'blocked_question',
          message: 'An open question blocks the task.',
          request_id: 'fixture',
        },
      }).success,
    ).toBe(true);
  });

  it('bounds list input and exposes explicit addressed-to-me filtering without scope selectors', () => {
    expect(questionListQuerySchema.parse({})).toEqual({ limit: 25 });
    expect(
      questionListQuerySchema.parse({
        limit: '100',
        state: 'open',
        addressee_id: 'me',
        requester_id: principalId,
      }),
    ).toEqual({
      limit: 100,
      state: 'open',
      addressee_id: 'me',
      requester_id: principalId,
    });
    expect(
      questionHistoryQuerySchema.parse({ limit: '1', cursor: 'c2NvcGU' }),
    ).toEqual({ limit: 1, cursor: 'c2NvcGU' });
    for (const value of [
      { limit: '0' },
      { limit: '101' },
      { limit: '2\n' },
      { limit: 2 },
      { cursor: 'a\n' },
      { cursor: '=' },
      { cursor: 'a'.repeat(1025) },
      { project_id: taskId },
      { workspace_id: taskId },
      { state: 'cancelled' },
      { addressee_id: 'unassigned' },
    ])
      expect(questionListQuerySchema.safeParse(value).success).toBe(false);
    expect(
      questionHistoryQuerySchema.safeParse({ addressee_id: 'me' }).success,
    ).toBe(false);
  });
});
