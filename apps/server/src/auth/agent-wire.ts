import {
  agentDetailResponseSchema,
  agentGrantCapabilitiesResponseSchema,
  agentGrantCapabilitiesSchema,
  agentGrantMetadataSchema,
  agentGrantResponseSchema,
  agentGrantRevokeResponseSchema,
  agentListResponseSchema,
  agentResponseSchema,
  agentSummarySchema,
  agentTokenIssueResponseSchema,
  agentTokenMetadataSchema,
  agentTokenRevokeResponseSchema,
} from '@arkebraid/contracts';
import type {
  AgentDetail,
  AgentGrantMetadata,
  AgentSummary,
  AgentTokenMetadata,
} from '@arkebraid/db';
import type { AgentGrantCapabilities } from '@arkebraid/domain';

/**
 * The domain and database layers use internal camelCase DTOs. The HTTP API is
 * bound to the committed snake_case wire contracts. These builders are the
 * single explicit mapping point: each one constructs only contract fields,
 * normalises instants to UTC ISO strings, drops the nullable revoked instant
 * when absent, and validates the result with the strict contract schema before
 * it is returned.
 */

function instant(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export function serializeAgentSummary(value: AgentSummary) {
  return agentSummarySchema.parse({
    id: value.id,
    name: value.name,
    status: value.status,
    created_at: instant(value.createdAt),
  });
}

function serializeAgentTokenMetadata(value: AgentTokenMetadata) {
  return agentTokenMetadataSchema.parse({
    id: value.id,
    agent_id: value.agentId,
    label: value.label,
    expires_at: instant(value.expiresAt),
    revoked_at: value.revokedAt === null ? null : instant(value.revokedAt),
    created_at: instant(value.createdAt),
  });
}

function serializeAgentGrantMetadata(value: AgentGrantMetadata) {
  return agentGrantMetadataSchema.parse({
    project_id: value.projectId,
    project_name: value.projectName,
    level: value.level,
    pull_enabled: value.pullEnabled,
  });
}

export function agentListResponse(
  agents: readonly AgentSummary[],
  apiOrigin: string,
) {
  return agentListResponseSchema.parse({
    agents: agents.map(serializeAgentSummary),
    api_origin: apiOrigin,
  });
}

export function agentResponse(agent: AgentSummary) {
  return agentResponseSchema.parse({ agent: serializeAgentSummary(agent) });
}

export function agentDetailResponse(detail: AgentDetail) {
  return agentDetailResponseSchema.parse({
    agent: serializeAgentSummary(detail.agent),
    tokens: detail.tokens.map(serializeAgentTokenMetadata),
    grants: detail.grants.map(serializeAgentGrantMetadata),
  });
}

export function agentTokenIssueResponse(
  token: AgentTokenMetadata,
  tokenValue: string,
  apiOrigin: string,
) {
  return agentTokenIssueResponseSchema.parse({
    token: serializeAgentTokenMetadata(token),
    token_value: tokenValue,
    api_origin: apiOrigin,
  });
}

export function agentTokenRevokeResponse(value: {
  readonly tokenId: string;
  readonly revoked: boolean;
}) {
  return agentTokenRevokeResponseSchema.parse({
    token_id: value.tokenId,
    revoked: value.revoked,
  });
}

export function agentGrantResponse(value: {
  readonly grant: AgentGrantMetadata;
  readonly changed: boolean;
}) {
  return agentGrantResponseSchema.parse({
    grant: serializeAgentGrantMetadata(value.grant),
    changed: value.changed,
  });
}

export function agentGrantRevokeResponse(value: {
  readonly projectId: string;
  readonly agentId: string;
  readonly revoked: boolean;
}) {
  return agentGrantRevokeResponseSchema.parse({
    project_id: value.projectId,
    agent_id: value.agentId,
    revoked: value.revoked,
  });
}

function serializeAgentGrantCapabilities(value: AgentGrantCapabilities) {
  return agentGrantCapabilitiesSchema.parse({
    project_id: value.projectId,
    project_name: value.projectName,
    level: value.level,
    pull_enabled: value.pullEnabled,
    preset: value.preset,
    capabilities: value.capabilities,
  });
}

/** Explicit owner read of one agent's grant, including its stored preset. */
export function agentGrantCapabilitiesResponse(value: {
  readonly grant: AgentGrantCapabilities;
}) {
  return agentGrantCapabilitiesResponseSchema.parse({
    grant: serializeAgentGrantCapabilities(value.grant),
  });
}
