import { defineOpenAPIConnection } from 'eve/connections';
import { RUN_ID } from '../../lib/run-id.js';
import { arkebraidOpenApi } from '../spec/arkebraid-openapi.js';

/**
 * The smallest ArkeBraid surface an agent needs to pick up, work and hand off
 * one task. Everything else stays out of the tool list on purpose.
 */
const OPERATIONS = [
  'getIdentity',
  'getTask',
  'claimTask',
  'saveTaskResult',
  'addTaskArtifactReference',
  'submitTaskReview',
  'handoffTask',
] as const;

const token = (): string => {
  const value = process.env.ARKEBRAID_API_TOKEN;
  if (value === undefined || value.length === 0) {
    throw new Error(
      'ARKEBRAID_API_TOKEN is not set; the connection refuses to call the API unauthenticated.',
    );
  }
  return value;
};

const origin = (): string | undefined => {
  const value = process.env.ARKEBRAID_API_URL;
  if (value === undefined || value.length === 0) return undefined;
  return value;
};

const configuredOrigin = origin();

export default defineOpenAPIConnection({
  description:
    'ArkeBraid REST API for agent-eligible task work: read identity and task state, claim a task, save results, attach artifact references, submit a review and hand off.',
  spec: arkebraidOpenApi,
  ...(configuredOrigin === undefined ? {} : { baseUrl: configuredOrigin }),
  operations: { allow: [...OPERATIONS] },
  auth: {
    getToken: async () => ({ token: token() }),
  },
  toolCall: {
    providedArguments: {
      // The server requires a distinct Idempotency-Key per write and replays
      // within 24h per principal/operation/key. eve's callId is unique per
      // session only, so the run nonce keeps the key unique per write across
      // runs while staying stable for a retry inside one run.
      'Idempotency-Key': ({ callId }) => `arkebraid-${RUN_ID}-${callId}`,
    },
  },
});
