import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createAgentAccountMock, issueAgentTokenMock } = vi.hoisted(() => ({
  createAgentAccountMock: vi.fn(),
  issueAgentTokenMock: vi.fn(),
}));

vi.mock('@arkebraid/db', () => ({
  createAgentAccount: createAgentAccountMock,
  issueAgentToken: issueAgentTokenMock,
  provisionOwnerAccount: vi.fn(),
}));

import {
  createAgentCredentials,
  generateAgentToken,
  hashAgentToken,
  issueAgentCredentials,
} from './credentials.js';

const pool = {} as never;

describe('agent credentials', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the raw token once and stores only its SHA-256 hash', async () => {
    const expiresAt = new Date('2027-01-01T00:00:00.000Z');
    createAgentAccountMock.mockResolvedValue({
      principalId: 'principal-1',
      tokenId: 'token-1',
      expiresAt,
    });

    const result = await createAgentCredentials(pool, {
      name: 'Agent',
      label: 'label',
      expiresAt,
    });

    expect(result.token).toMatch(/^ab_[A-Za-z0-9_-]{43}$/);
    expect(result).toMatchObject({
      principalId: 'principal-1',
      tokenId: 'token-1',
      expiresAt,
    });

    const input = createAgentAccountMock.mock.calls[0]?.[1];
    expect(input).toBeDefined();
    expect(input).toMatchObject({
      name: 'Agent',
      label: 'label',
      expiresAt,
      tokenHash: createHash('sha256').update(result.token).digest('hex'),
    });
    expect(input).not.toHaveProperty('token');
    expect(input?.tokenHash).not.toContain(result.token);
  });

  it('issues a new token for an existing agent without persisting the raw value', async () => {
    const expiresAt = new Date('2027-01-01T00:00:00.000Z');
    issueAgentTokenMock.mockResolvedValue({
      principalId: 'principal-1',
      tokenId: 'token-2',
      expiresAt,
    });

    const result = await issueAgentCredentials(pool, {
      principalId: 'principal-1',
      label: 'label',
      expiresAt,
    });

    expect(result.token).toMatch(/^ab_[A-Za-z0-9_-]{43}$/);
    const input = issueAgentTokenMock.mock.calls[0]?.[1];
    expect(input).toBeDefined();
    expect(input).toMatchObject({
      principalId: 'principal-1',
      label: 'label',
      expiresAt,
      tokenHash: createHash('sha256').update(result.token).digest('hex'),
    });
    expect(input).not.toHaveProperty('token');
  });

  it('generates distinct URL-safe tokens and lowercase hex hashes', () => {
    const first = generateAgentToken();
    const second = generateAgentToken();
    expect(first).not.toBe(second);
    expect(hashAgentToken(first)).toMatch(/^[0-9a-f]{64}$/);
  });
});
