import { describe, expect, it } from 'vitest';
import {
  activeClaimSchema,
  errorEnvelopeSchema,
  taskClaimSchema,
  taskCompleteSchema,
  taskCompletionSchema,
  taskRecoverSchema,
  taskReleaseSchema,
} from './index.js';

const generation = '00000000-0000-4000-8000-000000000001';
const principalId = '00000000-0000-4000-8000-000000000002';
const reason = '  Saved work checked; taking over e\u0301 😀\r\n';
const result =
  '  Completed e\u0301 😀\r\n[Artifact](https://example.test/result)\n';

describe('execution command contracts', () => {
  it('requires a strict empty claim intent and a generation for release', () => {
    expect(taskClaimSchema.parse({})).toEqual({});
    expect(
      taskClaimSchema.parse({ acknowledged_handoff_id: generation }),
    ).toEqual({ acknowledged_handoff_id: generation });
    expect(taskReleaseSchema.parse({ generation })).toEqual({ generation });
    for (const value of [
      undefined,
      null,
      [],
      { generation },
      { principal_id: principalId },
      { assignee_id: principalId },
      { acknowledged_handoff_id: null },
      { acknowledged_handoff_id: 'invalid' },
      { acknowledged_handoff_id: generation, principal_id: principalId },
    ])
      expect(taskClaimSchema.safeParse(value).success).toBe(false);
    for (const value of [
      {},
      { generation: null },
      { generation: 'invalid' },
      { generation, principal_id: principalId },
    ])
      expect(taskReleaseSchema.safeParse(value).success).toBe(false);
  });

  it('requires explicit completion mode and preserves authored result with defaults', () => {
    expect(taskCompleteSchema.parse({ mode: 'claimed', generation })).toEqual({
      mode: 'claimed',
      generation,
      result: '',
    });
    expect(taskCompleteSchema.parse({ mode: 'quick' })).toEqual({
      mode: 'quick',
      result: '',
    });
    for (const command of [
      { mode: 'claimed', generation, result },
      { mode: 'quick', result },
    ])
      expect(taskCompleteSchema.parse(command)).toEqual(command);
  });

  it.each([
    {},
    { generation },
    { mode: 'claimed' },
    { mode: 'claimed', generation: null },
    { mode: 'claimed', generation: 'invalid' },
    { mode: 'quick', generation },
    { mode: 'quick', result: null },
    { mode: 'quick', author_id: principalId },
    { mode: 'claimed', generation, expected_version: 1 },
    { mode: 'complete' },
  ])('rejects ambiguous, malformed or forged completion input', (value) => {
    expect(taskCompleteSchema.safeParse(value).success).toBe(false);
  });

  it('requires explicit expected generation, including explicit null for unclaimed recovery', () => {
    expect(
      taskRecoverSchema.parse({ action: 'release', generation, reason }),
    ).toEqual({ action: 'release', generation, reason });
    for (const expected of [generation, null]) {
      expect(
        taskRecoverSchema.parse({
          action: 'start',
          generation: expected,
          reason,
        }),
      ).toEqual({ action: 'start', generation: expected, reason });
      expect(
        taskRecoverSchema.parse({
          action: 'complete',
          generation: expected,
          reason,
        }),
      ).toEqual({
        action: 'complete',
        generation: expected,
        reason,
        result: '',
      });
    }
    const command = { action: 'complete', generation, reason, result };
    expect(taskRecoverSchema.parse(command)).toEqual(command);
  });

  it.each([
    { action: 'release', generation: null, reason },
    { action: 'release', generation, reason, result },
    { action: 'start', generation, reason, result },
    { action: 'start', reason },
    { action: 'complete', reason },
    { action: 'complete', generation, reason, author_id: principalId },
    { action: 'invalidate', generation, reason },
    { action: 'start', generation, reason: '' },
    { action: 'start', generation, reason: ' \t\r\n' },
    { action: 'start', generation, reason: 'x'.repeat(1_001) },
  ])('rejects incomplete or overbroad owner recovery intent', (value) => {
    expect(taskRecoverSchema.safeParse(value).success).toBe(false);
  });

  it('bounds authored recovery reasons and completion results without normalization', () => {
    expect(
      taskRecoverSchema.parse({
        action: 'start',
        generation: null,
        reason: 'x'.repeat(1_000),
      }).reason,
    ).toHaveLength(1_000);
    expect(
      taskCompleteSchema.parse({ mode: 'quick', result: 'x'.repeat(20_000) })
        .result,
    ).toHaveLength(20_000);
    for (const invalid of [
      'x'.repeat(20_001),
      'bad\0',
      'bad\uD800',
      'bad\uDC00',
    ]) {
      expect(
        taskCompleteSchema.safeParse({ mode: 'quick', result: invalid })
          .success,
      ).toBe(false);
      expect(
        taskCompleteSchema.safeParse({
          mode: 'claimed',
          generation,
          result: invalid,
        }).success,
      ).toBe(false);
      expect(
        taskRecoverSchema.safeParse({
          action: 'complete',
          generation,
          reason,
          result: invalid,
        }).success,
      ).toBe(false);
    }
    for (const invalid of ['bad\0', 'bad\uD800', 'bad\uDC00'])
      expect(
        taskRecoverSchema.safeParse({
          action: 'start',
          generation,
          reason: invalid,
        }).success,
      ).toBe(false);
  });
});

describe('public execution projections', () => {
  const claim = {
    generation,
    principal_id: principalId,
    principal: { id: principalId, kind: 'agent', display_name: 'Named agent' },
    acquired_at: '2026-11-15T12:00:00.000Z',
  };
  const completion = {
    id: '00000000-0000-4000-8000-000000000003',
    generation,
    author_id: principalId,
    result,
    created_at: '2026-11-15T12:01:00.000Z',
  };

  it('exposes the current holder and durable completion without private attribution fields', () => {
    expect(activeClaimSchema.parse(claim)).toEqual({
      ...claim,
      last_progress_at: null,
      acknowledged_handoff_id: null,
    });
    expect(taskCompletionSchema.parse(completion)).toEqual(completion);
    expect(
      activeClaimSchema.safeParse({ ...claim, recovery_reason: reason })
        .success,
    ).toBe(false);
    expect(
      activeClaimSchema.safeParse({
        ...claim,
        principal: { ...claim.principal, workspace_id: principalId },
      }).success,
    ).toBe(false);
    expect(
      taskCompletionSchema.safeParse({ ...completion, private_hash: 'hidden' })
        .success,
    ).toBe(false);
  });

  it('rejects invalid generations, timestamps and unsupported stored result encoding', () => {
    expect(
      activeClaimSchema.safeParse({ ...claim, generation: 'invalid' }).success,
    ).toBe(false);
    expect(
      activeClaimSchema.safeParse({ ...claim, acquired_at: '2026-11-15' })
        .success,
    ).toBe(false);
    expect(
      taskCompletionSchema.safeParse({ ...completion, result: 'bad\0' })
        .success,
    ).toBe(false);
  });

  it.each([
    'project_paused',
    'conflict_existing_claim',
    'conflict_foreign_claim',
    'claim_required',
    'claim_invalid_generation',
  ])('preserves stable execution error %s', (code) => {
    const value = {
      error: { code, message: 'Operation failed.', request_id: 'request-1' },
    };
    expect(errorEnvelopeSchema.parse(value)).toEqual(value);
  });
});
