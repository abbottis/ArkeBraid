import { createHash, randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import {
  createAgentAccount,
  issueAgentToken,
  provisionOwnerAccount,
  type CreateAgentAccountResult,
  type ProvisionOwnerAccountResult,
} from '@arkebraid/db';
import { hashPassword } from './password.js';

export interface ProvisionOwnerCredentialsInput {
  readonly login: string;
  readonly password: string;
}

export interface CreateAgentCredentialsInput {
  readonly name: string;
  readonly label: string;
  readonly expiresAt: Date;
}

export interface IssueAgentCredentialsInput {
  readonly principalId: string;
  readonly label: string;
  readonly expiresAt: Date;
}

export interface AgentCredentialsResult extends CreateAgentAccountResult {
  readonly token: string;
}

export function generateAgentToken(): string {
  return `ab_${randomBytes(32).toString('base64url')}`;
}

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function provisionOwnerCredentials(
  pool: Pool,
  input: ProvisionOwnerCredentialsInput,
): Promise<ProvisionOwnerAccountResult> {
  const passwordHash = await hashPassword(input.password);
  return provisionOwnerAccount(pool, {
    login: input.login,
    passwordHash,
  });
}

export async function createAgentCredentials(
  pool: Pool,
  input: CreateAgentCredentialsInput,
): Promise<AgentCredentialsResult> {
  const token = generateAgentToken();
  const result = await createAgentAccount(pool, {
    name: input.name,
    label: input.label,
    tokenHash: hashAgentToken(token),
    expiresAt: input.expiresAt,
  });
  return { ...result, token };
}

export async function issueAgentCredentials(
  pool: Pool,
  input: IssueAgentCredentialsInput,
): Promise<AgentCredentialsResult> {
  const token = generateAgentToken();
  const result = await issueAgentToken(pool, {
    principalId: input.principalId,
    label: input.label,
    tokenHash: hashAgentToken(token),
    expiresAt: input.expiresAt,
  });
  return { ...result, token };
}
